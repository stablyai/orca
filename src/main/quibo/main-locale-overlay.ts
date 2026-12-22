import type { SupportedUiLocale } from '../../shared/i18n/ui-locale'
import { mergeLocaleOverlay, type LocaleCatalogTree } from '../../shared/quibo/locale-overlay'

// Literal specifiers keep one lazy chunk per language.
const OVERLAYS: Record<
  Exclude<SupportedUiLocale, 'en'>,
  () => Promise<{ default: LocaleCatalogTree }>
> = {
  de: () => import('../../renderer/src/i18n/quibo/de.json'),
  es: () => import('../../renderer/src/i18n/quibo/es.json'),
  fr: () => import('../../renderer/src/i18n/quibo/fr.json'),
  ja: () => import('../../renderer/src/i18n/quibo/ja.json'),
  ko: () => import('../../renderer/src/i18n/quibo/ko.json'),
  pt: () => import('../../renderer/src/i18n/quibo/pt.json'),
  ru: () => import('../../renderer/src/i18n/quibo/ru.json'),
  tr: () => import('../../renderer/src/i18n/quibo/tr.json'),
  zh: () => import('../../renderer/src/i18n/quibo/zh.json'),
  'zh-Hant': () => import('../../renderer/src/i18n/quibo/zh-Hant.json')
}
const OVERLAY_MAP = new Map(Object.entries(OVERLAYS))

/** Orca's catalog for `language` with Quibo's entries on top. */
export async function withQuiboLocale(
  language: string,
  catalog: LocaleCatalogTree
): Promise<LocaleCatalogTree> {
  const overlay = await OVERLAY_MAP.get(language)?.()
  return overlay ? mergeLocaleOverlay(catalog, overlay.default) : catalog
}
