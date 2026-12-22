// Quibo's entries over Orca's catalogs in ../locales; merged when a language loads.
import de from './de.json?url'
import es from './es.json?url'
import fr from './fr.json?url'
import ja from './ja.json?url'
import ko from './ko.json?url'
import pt from './pt.json?url'
import ru from './ru.json?url'
import tr from './tr.json?url'
import zh from './zh.json?url'
import zhHant from './zh-Hant.json?url'
import type { SupportedUiLocale } from '../../../../shared/i18n/ui-locale'

const URLS: Record<Exclude<SupportedUiLocale, 'en'>, string> = {
  de,
  es,
  fr,
  ja,
  ko,
  pt,
  ru,
  tr,
  zh,
  'zh-Hant': zhHant
}

export const QUIBO_LOCALE_URLS = new Map<string, string>(Object.entries(URLS))
