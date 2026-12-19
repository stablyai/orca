import { DEFAULT_APP_FONT_FAMILY } from '../../../../shared/app-lifecycle/appearance/app-font-family'
import { fontFamilyListBuilder } from '../../../../shared/styles/font-family-list'

/** Japanese and Traditional Chinese readers keep their system's own glyph shapes. */
export function chineseFontFallbacks(languages: readonly string[]): string[] {
  const cjk = languages.find((language) => /^(zh|ja|ko)\b/i.test(language)) ?? ''
  return /^(ja|zh-(hant|tw|hk|mo))\b/i.test(cjk)
    ? []
    : ['PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC']
}

export const CHINESE_FONT_FALLBACKS = chineseFontFallbacks(globalThis.navigator?.languages ?? [])

const APP_FONT_FALLBACKS = [
  DEFAULT_APP_FONT_FAMILY,
  '-apple-system',
  'BlinkMacSystemFont',
  'Segoe UI',
  ...CHINESE_FONT_FALLBACKS,
  'sans-serif'
]

export const buildAppFontFamily = fontFamilyListBuilder(APP_FONT_FALLBACKS)
