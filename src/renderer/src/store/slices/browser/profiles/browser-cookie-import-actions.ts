import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '../../../../../../shared/rpc-contract/rpc-result-by-method'
import { translate } from '@/i18n/i18n'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { BrowserSlice } from '../browser-slice-contract'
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
import type { AppStoreGet, AppStoreSet } from '../../../types'

/** Chosen sites use their own method, so a server too old to scope refuses instead of importing all. */
async function importOnServer(
  environmentId: string,
  params: Record<string, unknown>,
  sites: readonly string[] | undefined,
  pairingRevision: ReturnType<typeof captureRuntimeEnvironmentRequestRevision>
): Promise<BrowserProfileImportFromBrowserResult> {
  try {
    return await callRuntimeRpc<
      RpcResultByMethod[
        | 'browser.profileImportSitesFromBrowser'
        | 'browser.profileImportFromBrowser']
    >(
      { kind: 'environment', environmentId },
      sites ? 'browser.profileImportSitesFromBrowser' : 'browser.profileImportFromBrowser',
      sites ? { ...params, sites: [...sites] } : params,
      { timeoutMs: 30_000, expectedEnvironmentPairingRevision: pairingRevision }
    )
  } catch (error) {
    if (sites && isMethodMissing(error, HOSTS_BEFORE.v1_4_307)) {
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
  set: AppStoreSet,
  get: AppStoreGet
): Pick<BrowserSlice, 'importCookiesFromBrowser' | 'clearBrowserProfileCookies'> {
  return {
    importCookiesFromBrowser: async (
      profileId,
      browserFamily,
      browserProfile?,
      pageRoute?,
      sites?,
      sourceMachine?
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
      if (runtimeEnvironmentId) {
        set((state) =>
          browserImportStateForHostUpdate(state, hostId, {
            profileId,
            status: 'importing',
            summary: null,
            error: null
          })
        )
        // Why: tracked across the try so a failed fallback RPC still reports the machine it ran on.
        let ranOnClient = false
        try {
          // Client-hosted pages use desktop login jars; headless remote detection/import finds nothing.
          // A page's import never returns null, so it never falls back to the server's own store.
          const clientHostResult = await window.api.browser.sessionImportFromBrowserForClientHost({
            ...clientHostCookieImportTarget(
              initialState,
              runtimeEnvironmentId,
              profileId,
              pageRoute
            ),
            browserFamily,
            browserProfile,
            sourceMachine,
            ...siteScope
          })
          ranOnClient = clientHostResult != null
          const pairingRevision = captureRuntimeEnvironmentRequestRevision(runtimeEnvironmentId)
          const result: BrowserProfileImportFromBrowserResult =
            clientHostResult ??
            (await importOnServer(
              runtimeEnvironmentId,
              { profileId, browserFamily, browserProfile, supportsPartitionSkippedCookies: true },
              siteScope.sites,
              pairingRevision
            ))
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
          return retainCookieImportExecutionHost(
            result,
            hostId,
            executionHostLabel,
            ranOnClient ? 'client' : 'remote'
          )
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
            ranOnClient ? 'client' : 'remote'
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
      let ok = false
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
