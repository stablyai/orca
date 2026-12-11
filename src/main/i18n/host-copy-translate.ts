import { englishTranslate, type CopyTranslate } from '../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'

// For code orcad and the CLI also load: main-i18n pulls in Electron, so headless hosts keep the English.
export const translateHostCopy: CopyTranslate = (key, fallback, values) =>
  (getRuntimeDesktopSurface().translateNotification ?? englishTranslate)(key, fallback, values)
