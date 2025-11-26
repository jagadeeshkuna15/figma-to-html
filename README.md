### 🌟 Figma → HTML/CSS Generator

A system that converts Figma designs into clean, browser-ready HTML & CSS.

## 🚀 Overview

This project takes any Figma mock, extracts its layout using the Figma REST API, and generates a fully positioned HTML/CSS replica. It was originally built for the Softlight Engineering Take-Home Assignment, but the system generalizes to any Figma file.

The goal: pixel-level accuracy, including spacing, fonts, gradients, borders, and absolute positioning.

## 🔧 How It Works

The generator performs four core steps:

1. Fetch Figma JSON
Retrieves your file using the Figma REST API (with caching so no repeated API calls).

2. Normalize the Node Tree
Converts Figma’s complex node structure into a simpler IR (Intermediate Representation).

3. Generate Styles
Extracts fills, gradients, strokes, and text typography into reusable CSS classes.

4. Export HTML & CSS
Creates:

dist/index.html

dist/styles.css
These files visually match the original mock.

## ▶️ Running the Project
1. Set your Figma token

PowerShell:

$env:FIGMA_TOKEN="YOUR_FIGMA_TOKEN"

2. Run generator
node index.js YOUR_FILE_KEY


Output will appear in the dist/ folder.

3. Open the result

Just open:

dist/index.html

…in your browser.

## ⚠️ Known Limitations

Even though the generator is robust, some Figma features are difficult to translate perfectly:

Auto-layout paddings & distributions may not be 100% accurate in rare cases

Complex text bounding box behavior differs slightly between browsers and Figma

Blurs & shadows depend on browser rendering engines

Figma constraints (e.g., responsive layout rules) are not implemented

Gradients use simplified direction handling

Very nested frames may require manual fine-tuning

## 📚 Tech Stack

Node.js

Figma REST API

HTML/CSS absolute layout engine
