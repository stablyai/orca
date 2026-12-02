import katex from 'katex'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../../shared/markdown/markdown-math-rules'

const renderedMath = new BoundedMap<string, string | null>({
  maxEntries: 1_000,
  maxBytes: 4 * 1024 * 1024,
  sizeOf: (html, key) => 256 + 2 * (key.length + (html?.length ?? 0))
})

const warmedFonts = new WeakMap<FontFaceSet, Promise<unknown>>()

export function warmTerminalMathFonts(fonts: FontFaceSet): Promise<unknown> {
  let ready = warmedFonts.get(fonts)
  if (!ready) {
    ready = Promise.allSettled([
      fonts.load('1em KaTeX_Main'),
      fonts.load('italic 1em KaTeX_Math'),
      fonts.load('1em KaTeX_Size1'),
      fonts.load('1em KaTeX_Size2')
    ])
    warmedFonts.set(fonts, ready)
  }
  return ready
}

export function renderTerminalMath(
  tex: string,
  displayMode: boolean,
  compactDelimiters = false
): string | null {
  const key = `${displayMode}:${compactDelimiters}:${tex}`
  const cached = renderedMath.get(key)
  if (cached !== undefined) {
    return cached
  }
  let html: string | null = null
  try {
    html = katex.renderToString(tex, {
      ...MARKDOWN_MATH_KATEX_SETTINGS,
      displayMode,
      output: 'html',
      throwOnError: true,
      macros: {
        '\\E': '\\mathbb{E}',
        '\\label': '\\@firstoftwo{}{#1}',
        ...(compactDelimiters
          ? { '\\left': '\\mathinner{\\mathopen{#1}', '\\right': '\\mathclose{#1}}' }
          : {})
      }
    })
  } catch {
    // The xterm cells already provide the fallback for invalid or unsupported TeX.
  }
  renderedMath.set(key, html)
  return html
}
