import { browserCookieImportFailure } from '../../../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'
import type { BrowserCookieImportResult } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserDetectProfilesResult } from '../../../../../../shared/browser/runtime/runtime-browser-contracts'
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
import type { BrowserDetection } from './browser-profile-slice-contract'
import {
  browserCookiePairingRevision,
  clientHostCookieImportTarget,
  pageCookieImportHostId
} from './browser-page-cookie-import-route'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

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
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<
  BrowserSlice,
  'importCookiesToProfile' | 'clearBrowserSessionImportState' | 'fetchDetectedBrowsers'
> {
  return {
    importCookiesToProfile: async ({ hostId, profileId, pairingRevision, pageRoute }) => {
      const initialState = get()
      const executionHostLabel = selectExecutionHostDisplayLabel(initialState, hostId)
      const currentHostId =
        pageCookieImportHostId(pageRoute) ?? getBrowserSettingsHostId(initialState)
      if (currentHostId !== hostId) {
        return retainCookieImportExecutionHost(
          browserCookieImportFailure('connectionEnded'),
          hostId,
          executionHostLabel,
          'client'
        )
      }
      if (pageRoute?.kind === 'ssh') {
        return importSshPageCookies(get, pageRoute, () =>
          window.api.browser.sessionImportCookies({ profileId, sshTargetId: pageRoute.sshTargetId })
        )
      }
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
        let result: BrowserCookieImportResult
        if (runtimeEnvironmentId) {
          const target = clientHostCookieImportTarget(
            initialState,
            runtimeEnvironmentId,
            profileId,
            pageRoute
          )
          result =
            target.pairingRevision === pairingRevision
              ? ((await window.api.browser.sessionImportCookiesForClientHost(target)) ??
                remoteCookieImportUnavailable())
              : browserCookieImportFailure('serverRepaired')
        } else {
          result = await window.api.browser.sessionImportCookies({
            profileId,
            ...(parsedHostId?.kind === 'ssh' ? { sshTargetId: parsedHostId.targetId } : {})
          })
        }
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

    clearBrowserSessionImportState: () => {
      set({ browserSessionImportState: null })
    },

    fetchDetectedBrowsers: async () => {
      const state = get()
      const hostId = getBrowserSettingsHostId(state)
      const environmentId = getBrowserSettingsRuntimeEnvironmentId(state)
      let detection: BrowserDetection = { detectedBrowsers: [], detectedBrowsersHost: null }
      try {
        if (environmentId) {
          const pairingRevision = browserCookiePairingRevision(state, environmentId)
          const desktop = await window.api.browser.sessionDetectBrowsersForClientHost({
            environmentId,
            pairingRevision
          })
          const browsers =
            desktop ??
            (
              await callRuntimeRpc<BrowserDetectProfilesResult>(
                { kind: 'environment', environmentId },
                'browser.profileDetectBrowsers',
                undefined,
                { timeoutMs: 15_000, expectedEnvironmentPairingRevision: pairingRevision }
              )
            ).browsers
          if (browserCookiePairingRevision(get(), environmentId) !== pairingRevision) {
            return detection
          }
          detection = {
            detectedBrowsers: browsers,
            detectedBrowsersHost: {
              environmentId,
              pairingRevision,
              machine: desktop === null ? 'remote' : 'client',
              hostLabel: selectExecutionHostDisplayLabel(state, hostId)
            }
          }
        } else if (state.detectedBrowsersLoaded && !state.detectedBrowsersHost) {
          return { detectedBrowsers: state.detectedBrowsers, detectedBrowsersHost: null }
        } else {
          detection.detectedBrowsers = await window.api.browser.sessionDetectBrowsers()
        }
      } catch {
        // Detection is best effort. Never reuse a previous host's list on error.
      }
      set((s) =>
        getBrowserSettingsHostId(s) === hostId ? { ...detection, detectedBrowsersLoaded: true } : s
      )
      return detection
    }
  }
}
