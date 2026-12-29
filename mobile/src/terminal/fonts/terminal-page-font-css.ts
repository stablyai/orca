import jetBrainsMonoLatinUrl from '../../../assets/fonts/JetBrainsMono-Latin.woff2'
import jetBrainsMonoLatinExtUrl from '../../../assets/fonts/JetBrainsMono-LatinExt.woff2'
import firaCodeLatinUrl from '../../../assets/fonts/FiraCode-Latin.woff2'
import firaCodeLatinExtUrl from '../../../assets/fonts/FiraCode-LatinExt.woff2'
import geistMonoLatinUrl from '../../../assets/fonts/GeistMono-Latin.woff2'
import geistMonoLatinExtUrl from '../../../assets/fonts/GeistMono-LatinExt.woff2'
import { terminalBundledFontCss } from './terminal-font-face-css.mjs'

/** The pickable terminal fonts, by the page's own files. Browsers fetch a face only once text uses it, so the unpicked cost nothing. */
export function terminalPageFontCss(): string {
  return [
    terminalBundledFontCss('jetbrains-mono', {
      latin: jetBrainsMonoLatinUrl,
      latinExt: jetBrainsMonoLatinExtUrl
    }),
    terminalBundledFontCss('fira-code', { latin: firaCodeLatinUrl, latinExt: firaCodeLatinExtUrl }),
    terminalBundledFontCss('geist-mono', {
      latin: geistMonoLatinUrl,
      latinExt: geistMonoLatinExtUrl
    })
  ].join('\n')
}
