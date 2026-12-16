import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CookieImportOptions } from './cookie-import-contracts'

/** Keep the mutation lock until the native writes and their refresh record agree. */
export async function finishCookieImport(
  result: BrowserCookieImportResult,
  flush: (() => Promise<void>) | undefined,
  canWrite: () => boolean,
  finishWrite: CookieImportOptions['finishWrite']
): Promise<BrowserCookieImportResult> {
  if (!result.ok || result.summary.importedCookies === 0) {
    return result
  }
  try {
    await flush?.()
  } catch (error) {
    console.warn('[cookie-import] Native cookie flush failed', error)
    return {
      ok: false,
      reason:
        'Cookies were imported, but Orca could not save them to disk. They may be lost on restart.'
    }
  }
  if (!canWrite()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  return finishWrite ? finishWrite(result) : result
}
