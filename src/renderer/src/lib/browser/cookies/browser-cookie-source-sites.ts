import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'

/**
 * Sites in the source profile an import would read. Pages and SSH hosts read this desktop's
 * browsers; a paired server's profile reads the server's own unless this desktop hosts its pages.
 */
export async function listBrowserCookieImportSourceSites(args: {
  browserFamily: string
  browserProfile: string
  /** Set when the import fills a paired server's profile from Settings. */
  environmentId?: string
}): Promise<BrowserCookieSourceSitesResult> {
  const source = { browserFamily: args.browserFamily, browserProfile: args.browserProfile }
  const { environmentId } = args
  if (
    !environmentId ||
    (await window.api.browser.sessionDetectBrowsersForClientHost({ environmentId })) !== null
  ) {
    return window.api.browser.sessionListSourceSites(source)
  }
  try {
    return await callRuntimeRpc(
      { kind: 'environment', environmentId },
      'browser.profileListSourceSites',
      source,
      // As long as the server's own site reader may take.
      { timeoutMs: 60_000 }
    )
  } catch (error) {
    return {
      ok: false,
      reason: isMethodMissing(error, HOSTS_BEFORE.v1_4_307)
        ? translate(
            'browser.cookieImport.errors.serverCantImportSites',
            'Update Orca on this server to import chosen sites.'
          )
        : (readIpcErrorDetail(error) ?? String(error))
    }
  }
}
