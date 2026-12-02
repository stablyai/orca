type MathRowFit = {
  width: number
  scale: number
  fits: boolean
  retryDelimiters: boolean
}

export function measureSingleRowMath(
  content: HTMLElement,
  width: number,
  height: number,
  inline: boolean
): MathRowFit {
  const ink = content.querySelector('.katex-html') ?? content
  const size = ink.getBoundingClientRect()
  const usableHeight = inline && size.height > height + 0.5 ? height - 1 : height
  const widthScale = width / size.width
  const heightScale = usableHeight / size.height
  const scale = Math.min(1, widthScale, heightScale)
  if (scale >= 0.82) {
    return { width: size.width, scale, fits: true, retryDelimiters: false }
  }

  // KaTeX's rendered tree distinguishes nested fractions from sibling fractions.
  const stacked = ink.querySelector('.mfrac .mfrac, .mtable')
  const fraction = !stacked && ink.querySelector('.mfrac')
  const minimum = stacked ? 0.82 : fraction ? 0.72 : 0.78
  return {
    width: size.width,
    scale,
    fits: scale >= minimum,
    retryDelimiters: Boolean(fraction && widthScale >= minimum && heightScale < minimum)
  }
}

export function canCompactSingleRowDelimiters(tex: string): boolean {
  return (
    /(?<!\\)\\(?:left|right)\b/.test(tex) && !/\\(?:begin|middle)\b|\\(?:left|right)\s*\./.test(tex)
  )
}
