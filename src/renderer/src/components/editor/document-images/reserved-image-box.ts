export type ImageBox = { width: number; height: number }

// Why: a source-less <img> with alt text lays out as inline text and ignores its size. An
// inline-block with clipped overflow sits on the line exactly as the loaded image did.
export function reservedImageBoxStyle(box: ImageBox): React.CSSProperties {
  return {
    display: 'inline-block',
    overflow: 'hidden',
    width: box.width,
    aspectRatio: `${box.width} / ${box.height}`
  }
}
