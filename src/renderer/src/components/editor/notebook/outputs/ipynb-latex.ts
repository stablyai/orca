import katex from 'katex'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../../../shared/markdown/markdown-math-rules'

export type UnwrappedIpynbLatex = {
  tex: string
  displayMode: boolean
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    slashes += 1
  }
  return slashes % 2 === 1
}

function hasUnescapedDelimiter(text: string, delimiter: string): boolean {
  let index = text.indexOf(delimiter)
  while (index !== -1) {
    if (!isEscaped(text, index)) {
      return true
    }
    index = text.indexOf(delimiter, index + delimiter.length)
  }
  return false
}

const DELIMITERS: readonly { open: string; close: string; displayMode: boolean }[] = [
  { open: '$$', close: '$$', displayMode: true },
  { open: '\\[', close: '\\]', displayMode: true },
  { open: '\\(', close: '\\)', displayMode: false },
  { open: '$', close: '$', displayMode: false }
]

/** Strip a single outer LaTeX math delimiter pair; leave multi-expression or bare TeX intact. */
export function unwrapIpynbLatex(raw: string): UnwrappedIpynbLatex {
  const trimmed = raw.trim()
  for (const { open, close, displayMode } of DELIMITERS) {
    if (
      trimmed.length > open.length + close.length &&
      trimmed.startsWith(open) &&
      trimmed.endsWith(close) &&
      !isEscaped(trimmed, trimmed.length - close.length)
    ) {
      const inner = trimmed.slice(open.length, trimmed.length - close.length)
      if (
        !hasUnescapedDelimiter(inner, open) &&
        (open === close || !hasUnescapedDelimiter(inner, close))
      ) {
        return { tex: inner.trim(), displayMode }
      }
      return { tex: trimmed, displayMode: true }
    }
  }
  return { tex: trimmed, displayMode: true }
}

/** Render a Jupyter `text/latex` payload via KaTeX with untrusted settings; return null on failure. */
export function renderIpynbLatexHtml(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const { tex, displayMode } = unwrapIpynbLatex(trimmed)
  if (!tex) {
    return null
  }
  try {
    return katex.renderToString(tex, {
      ...MARKDOWN_MATH_KATEX_SETTINGS,
      displayMode,
      throwOnError: true
    })
  } catch {
    return null
  }
}
