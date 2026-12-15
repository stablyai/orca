import type { PdfScalePreference } from './pdf-scale-preference'
import {
  readFileViewPreference,
  writeFileViewPreference
} from '../view-mode/file-view-preference-storage'

export const PDF_SCALE_PREFERENCES_STORAGE_KEY = 'orca.pdf.scale-preferences.v1'

const MAX_PER_VIEW_SCALE_ENTRIES = 64
const perViewScaleCache = new Map<string, PdfScalePreference>()

export function readPdfViewScaleCache(viewKey: string): PdfScalePreference | null {
  const cached = perViewScaleCache.get(viewKey)
  if (cached === undefined) {
    return null
  }
  perViewScaleCache.delete(viewKey)
  perViewScaleCache.set(viewKey, cached)
  return cached
}

export function writePdfViewScaleCache(viewKey: string, preference: PdfScalePreference): void {
  perViewScaleCache.delete(viewKey)
  perViewScaleCache.set(viewKey, preference)
  if (perViewScaleCache.size > MAX_PER_VIEW_SCALE_ENTRIES) {
    const oldest = perViewScaleCache.keys().next().value
    if (oldest !== undefined) {
      perViewScaleCache.delete(oldest)
    }
  }
}

export function readPdfScalePreference(preferenceKey: string): PdfScalePreference | null {
  const value = readFileViewPreference(PDF_SCALE_PREFERENCES_STORAGE_KEY, preferenceKey)
  return value === 'page-width' || (typeof value === 'number' && Number.isFinite(value))
    ? value
    : null
}

export function writePdfScalePreference(
  preferenceKey: string,
  preference: PdfScalePreference
): void {
  writeFileViewPreference(PDF_SCALE_PREFERENCES_STORAGE_KEY, preferenceKey, preference)
}
