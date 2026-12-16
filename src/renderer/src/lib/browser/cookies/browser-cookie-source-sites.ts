import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import type { BrowserCookieImportHost } from '@/store/slices/browser/profiles/browser-profile-slice-contract'

/** List sites on the machine that produced the picker entries, even if hosting has changed. */
export async function listBrowserCookieImportSourceSites(args: {
  browserFamily: string
  browserProfile: string
  detectedHost: BrowserCookieImportHost | null
}): Promise<BrowserCookieSourceSitesResult> {
  const source = { browserFamily: args.browserFamily, browserProfile: args.browserProfile }
  const { detectedHost } = args
  if (detectedHost?.machine !== 'remote') {
    return window.api.browser.sessionListSourceSites(source)
  }
  const { environmentId, pairingRevision } = detectedHost
  try {
    return await callRuntimeRpc<BrowserCookieSourceSitesResult>(
      { kind: 'environment', environmentId },
      'browser.profileListSourceSites',
      source,
      // As long as the server's own site reader may take.
      { timeoutMs: 60_000, expectedEnvironmentPairingRevision: pairingRevision }
    )
  } catch (error) {
    return {
      ok: false,
      reason: hasRuntimeRpcErrorCode(error, 'method_not_found')
        ? translate(
            'browser.cookieImport.errors.serverCantImportSites',
            'Update Orca on this server to import chosen sites.'
          )
        : (readIpcErrorDetail(error) ?? String(error))
    }
  }
}
