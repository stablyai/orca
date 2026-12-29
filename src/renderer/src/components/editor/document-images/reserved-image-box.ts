export type ImageBox = { width: number; height: number }

// Why: a source-less <img> with alt text lays out as inline text and ignores its size. An
// inline-block with clipped overflow sits on the line exactly as the loaded image did. Hidden,
// or Chromium frames it and shows cut-off alt text; release the box when the image fails.
export function reservedImageBoxStyle(box: ImageBox): React.CSSProperties {
  return {
    display: 'inline-block',
    overflow: 'hidden',
    visibility: 'hidden',
    width: box.width,
    aspectRatio: `${box.width} / ${box.height}`
  }
}
