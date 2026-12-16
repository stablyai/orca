import { browserCookieImportFailure } from '../../../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { translate } from '@/i18n/i18n'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'
import type { BrowserCookieImportResult } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserProfileImportFromBrowserResult } from '../../../../../../shared/browser/runtime/runtime-browser-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import {
  getBrowserSettingsHostId,
  browserImportStateForHostUpdate,
  retainCookieImportExecutionHost
} from '../hosts/browser-host-state'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { importSshPageCookies } from './browser-ssh-page-cookie-import'
import {
  clientHostCookieImportTarget,
  pageCookieImportHostId
} from './browser-page-cookie-import-route'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { clearPairedServerProfileCookies } from './browser-paired-server-cookie-clear'
import { notifyCookieRefreshSourcesChanged } from '@/lib/browser/cookies/browser-cookie-refresh-events'

/** Chosen sites use their own method, so a server too old to scope refuses instead of importing all. */
async function importOnServer(
  environmentId: string,
  params: Record<string, unknown>,
  sites: readonly string[] | undefined,
  pairingRevision: number
): Promise<BrowserProfileImportFromBrowserResult> {
  try {
    return await callRuntimeRpc<BrowserProfileImportFromBrowserResult>(
      { kind: 'environment', environmentId },
      sites ? 'browser.profileImportSitesFromBrowser' : 'browser.profileImportFromBrowser',
      sites ? { ...params, sites: [...sites] } : params,
      { timeoutMs: 30_000, expectedEnvironmentPairingRevision: pairingRevision }
    )
  } catch (error) {
    if (sites && hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return {
        ok: false,
        reason: translate(
          'browser.cookieImport.errors.serverCantImportSites',
          'Update Orca on this server to import chosen sites.'
        )
      }
    }
    throw error
  }
}

export function createBrowserCookieImportActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'importCookiesFromBrowser' | 'clearBrowserProfileCookies'> {
  return {
    importCookiesFromBrowser: async (
      profileId,
      browserFamily,
      browserProfile?,
      pageRoute?,
      sites?,
      detectedHost?
    ) => {
      const siteScope = sites ? { sites: [...sites] } : {}
      if (pageRoute?.kind === 'ssh') {
        const sshResult = await importSshPageCookies(get, pageRoute, () =>
          window.api.browser.sessionImportFromBrowser({
            profileId,
            browserFamily,
            browserProfile,
            sshTargetId: pageRoute.sshTargetId,
            ...siteScope
          })
        )
        if (sshResult.ok) {
          notifyCookieRefreshSourcesChanged()
        }
        return sshResult
      }
      const initialState = get()
      const hostId = pageCookieImportHostId(pageRoute) ?? getBrowserSettingsHostId(initialState)
      const executionHostLabel = selectExecutionHostDisplayLabel(initialState, hostId)
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      if (detectedHost && detectedHost.environmentId !== runtimeEnvironmentId) {
        return retainCookieImportExecutionHost(
          browserCookieImportFailure('connectionEnded'),
          hostId,
          executionHostLabel,
          detectedHost.machine
        )
      }
      if (runtimeEnvironmentId) {
        set((state) =>
          browserImportStateForHostUpdate(state, hostId, {
            profileId,
            status: 'importing',
            summary: null,
            error: null
          })
        )
        const machine = pageRoute ? 'client' : (detectedHost?.machine ?? 'remote')
        try {
          const target = clientHostCookieImportTarget(
            initialState,
            runtimeEnvironmentId,
            profileId,
            pageRoute
          )
          let result: BrowserProfileImportFromBrowserResult
          if (
            (!pageRoute && !detectedHost) ||
            (detectedHost && detectedHost.pairingRevision !== target.pairingRevision)
          ) {
            result = browserCookieImportFailure('serverRepaired')
          } else if (!pageRoute && detectedHost?.machine === 'remote') {
            result = await importOnServer(
              detectedHost.environmentId,
              { profileId, browserFamily, browserProfile, supportsPartitionSkippedCookies: true },
              siteScope.sites,
              detectedHost.pairingRevision
            )
          } else {
            result =
              (await window.api.browser.sessionImportFromBrowserForClientHost({
                ...target,
                browserFamily,
                browserProfile,
                ...siteScope
              })) ?? browserCookieImportFailure('connectionEnded')
          }
          if (result.ok) {
            set((state) =>
              browserImportStateForHostUpdate(state, hostId, {
                profileId,
                status: 'success',
                summary: result.summary,
                error: null
              })
            )
            await get()
              .fetchBrowserSessionProfiles(hostId)
              .catch(() => {})
            notifyCookieRefreshSourcesChanged()
          } else {
            set((state) =>
              browserImportStateForHostUpdate(state, hostId, {
                profileId,
                status: 'error',
                summary: null,
                error: browserCookieImportFailureText(result)
              })
            )
          }
          return retainCookieImportExecutionHost(result, hostId, executionHostLabel, machine)
        } catch (err) {
          const reason = String((err as Error)?.message ?? err)
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: 'error',
              summary: null,
              error: reason
            })
          )
          return retainCookieImportExecutionHost(
            { ok: false as const, reason },
            hostId,
            executionHostLabel,
            machine
          )
        }
      }
      set((state) =>
        browserImportStateForHostUpdate(state, hostId, {
          profileId,
          status: 'importing',
          summary: null,
          error: null
        })
      )
      try {
        // Settings on an SSH host fills that host's jar for the profile, on this computer.
        const result: BrowserCookieImportResult = await window.api.browser.sessionImportFromBrowser(
          {
            profileId,
            browserFamily,
            browserProfile,
            ...(parsedHostId?.kind === 'ssh' ? { sshTargetId: parsedHostId.targetId } : {}),
            ...siteScope
          }
        )
        if (result.ok) {
          get().recordFeatureInteraction?.('cookie-import')
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: 'success',
              summary: result.summary,
              error: null
            })
          )
          await get()
            .fetchBrowserSessionProfiles(hostId)
            .catch(() => {})
          notifyCookieRefreshSourcesChanged()
        } else {
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: 'error',
              summary: null,
              error: browserCookieImportFailureText(result)
            })
          )
        }
        return retainCookieImportExecutionHost(result, hostId, executionHostLabel, 'client')
      } catch (err) {
        const reason = String((err as Error)?.message ?? err)
        set((state) =>
          browserImportStateForHostUpdate(state, hostId, {
            profileId,
            status: 'error',
            summary: null,
            error: reason
          })
        )
        return retainCookieImportExecutionHost(
          { ok: false as const, reason },
          hostId,
          executionHostLabel,
          'client'
        )
      }
    },

    clearBrowserProfileCookies: async ({
      hostId,
      profileId,
      pairingRevision,
      serverClearsAnyProfile
    }) => {
      const parsedHostId = parseExecutionHostId(hostId)
      let ok: boolean | 'server-only' | 'desktop-only' = false
      try {
        if (parsedHostId?.kind === 'ssh') {
          ok = await window.api.browser.sessionClearCookiesForSshHost({
            sshTargetId: parsedHostId.targetId,
            profileId
          })
        } else if (parsedHostId?.kind === 'runtime') {
          ok = await clearPairedServerProfileCookies(
            get,
            hostId,
            parsedHostId.environmentId,
            profileId,
            pairingRevision,
            serverClearsAnyProfile === true
          )
        } else {
          ok = await window.api.browser.sessionClearCookies({ profileId })
          if (ok) {
            get().recordFeatureInteraction?.('cookie-import')
          }
        }
      } catch {
        ok = false
      }
      // Even a partial clear drops a badge, so the rows re-read either way.
      await get()
        .fetchBrowserSessionProfiles(hostId)
        .catch(() => {})
      notifyCookieRefreshSourcesChanged()
      return ok
    }
  }
}
