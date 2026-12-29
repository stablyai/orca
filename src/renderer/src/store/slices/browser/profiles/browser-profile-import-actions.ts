import { browserPickerSources } from '../../../../../../shared/browser/import/firefox-profile-labels'
import type { BrowserSlice } from '../browser-slice-contract'
import type { BrowserCookieImportResult } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { desktopBrowserPickerSources } from '@/lib/browser/profiles/browser-picker-sources'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import {
  getBrowserSettingsHostId,
  getBrowserSettingsRuntimeEnvironmentId,
  browserImportStateForHostUpdate,
  retainCookieImportExecutionHost
} from '../hosts/browser-host-state'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { importSshPageCookies } from './browser-ssh-page-cookie-import'
import {
  clientHostCookieImportTarget,
  pageCookieImportHostId
} from './browser-page-cookie-import-route'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

function remoteCookieImportUnavailable(): BrowserCookieImportResult {
  return {
    ok: false,
    reason: translate(
      'auto.store.slices.browser.remoteCookieImportUnavailable',
      'Manual cookie file import is unavailable while a remote runtime is active.'
    )
  }
}

export function createBrowserProfileImportActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<BrowserSlice, 'importCookiesToProfile' | 'fetchDetectedBrowsers'> {
  const detections = new Map<ExecutionHostId, Promise<void>>()
  return {
    importCookiesToProfile: async (profileId, pageRoute?) => {
      if (pageRoute?.kind === 'ssh') {
        return importSshPageCookies(get, pageRoute, () =>
          window.api.browser.sessionImportCookies({ profileId, sshTargetId: pageRoute.sshTargetId })
        )
      }
      const initialState = get()
      const hostId = pageCookieImportHostId(pageRoute) ?? getBrowserSettingsHostId(initialState)
      const executionHostLabel = selectExecutionHostDisplayLabel(initialState, hostId)
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      set((state) =>
        browserImportStateForHostUpdate(state, hostId, {
          profileId,
          status: 'importing',
          summary: null,
          error: null
        })
      )
      try {
        // Under a remote runtime, only pages this desktop hosts can take a local cookie file.
        const result: BrowserCookieImportResult = runtimeEnvironmentId
          ? ((await window.api.browser.sessionImportCookiesForClientHost(
              clientHostCookieImportTarget(initialState, runtimeEnvironmentId, profileId, pageRoute)
            )) ?? remoteCookieImportUnavailable())
          : await window.api.browser.sessionImportCookies({
              profileId,
              ...(parsedHostId?.kind === 'ssh' ? { sshTargetId: parsedHostId.targetId } : {})
            })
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
        } else {
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: result.reason === 'canceled' ? 'idle' : 'error',
              summary: null,
              error: result.reason === 'canceled' ? null : browserCookieImportFailureText(result)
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

    fetchDetectedBrowsers: async () => {
      const hostId = getBrowserSettingsHostId(get())
      const runtimeEnvironmentId = getBrowserSettingsRuntimeEnvironmentId(get())
      if (!runtimeEnvironmentId) {
        const pending = detections.get(hostId)
        if (pending) {
          return pending
        }
      }
      const { promise, resolve } = Promise.withResolvers<void>()
      detections.set(hostId, promise)
      const isCurrent = (state: AppState): boolean =>
        detections.get(hostId) === promise && getBrowserSettingsHostId(state) === hostId
      try {
        let browsers: BrowserSlice['detectedBrowsers']
        let detectedBrowsersHost: BrowserSlice['detectedBrowsersHost'] = null
        if (runtimeEnvironmentId) {
          const hostLabel = selectExecutionHostDisplayLabel(get(), hostId)
          // This desktop hosts none of a server's pages before their first tab. Claim them as that tab would, or an import fills the server's own jar.
          await window.api.runtimeEnvironments.prepareBrowserClientHostPlacement({
            selector: runtimeEnvironmentId,
            preference: 'auto'
          })
          // Import reads the page-hosting machine’s browsers: client-hosted means desktop, not headless remote.
          const clientHostBrowsers = await window.api.browser.sessionDetectBrowsersForClientHost({
            environmentId: runtimeEnvironmentId
          })
          if (!isCurrent(get())) {
            return
          }
          const detected =
            clientHostBrowsers ??
            (
              await callRuntimeRpc(
                { kind: 'environment', environmentId: runtimeEnvironmentId },
                'browser.profileDetectBrowsers',
                undefined,
                { timeoutMs: 15_000 }
              )
            ).browsers
          browsers = browserPickerSources(detected)
          detectedBrowsersHost = {
            machine: clientHostBrowsers ? 'client' : 'remote',
            hostLabel
          }
        } else {
          const { detectedBrowsersLoaded, detectedBrowsers } = get()
          browsers = await desktopBrowserPickerSources(
            detectedBrowsersLoaded ? detectedBrowsers : null
          )
        }
        set((s) =>
          isCurrent(s)
            ? {
                detectedBrowsers: browsers,
                detectedBrowsersLoaded: true,
                detectedBrowsersHost
              }
            : s
        )
      } catch {
        set((s) => {
          if (!isCurrent(s)) {
            return s
          }
          return runtimeEnvironmentId
            ? { detectedBrowsers: [], detectedBrowsersLoaded: true, detectedBrowsersHost: null }
            : { detectedBrowsersLoaded: true }
        })
      } finally {
        const latest = detections.get(hostId)
        if (latest === promise) {
          detections.delete(hostId)
        } else {
          // The import dialog treats a completed search without a result as a failure.
          await latest
        }
        resolve()
      }
    }
  }
}
