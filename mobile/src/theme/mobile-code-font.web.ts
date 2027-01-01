import geistMonoLatinUrl from '../../assets/fonts/GeistMono-Latin.woff2'
import geistMonoLatinExtUrl from '../../assets/fonts/GeistMono-LatinExt.woff2'
import { terminalBundledFontCss } from '../terminal/fonts/terminal-font-face-css.mjs'
import { CSS_CODE_FONT_STACK } from './css-code-font-stack'

// Android has none of the system stack's faces and falls to Droid Sans Mono, one weight wide; the page
// ships Geist Mono (variable, already bundled for the terminal) so code reads the same on every phone.
if (typeof document !== 'undefined') {
  const style = document.createElement('style')
  style.textContent = terminalBundledFontCss('geist-mono', {
    latin: geistMonoLatinUrl,
    latinExt: geistMonoLatinExtUrl
  })
  document.head.append(style)
  // A face loads only once text asks for it; ask now, so the first chat draws its code in it
  // instead of swapping from the fallback mid-read and shifting the rows it measured.
  void document.fonts?.load('1em "Geist Mono"', 'a').catch(() => undefined)
}

export const codeFontFamily: string = `"Geist Mono", ${CSS_CODE_FONT_STACK}`
