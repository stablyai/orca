import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'
import type { BrowserProfileSetDefaultResult } from '../../../../../../shared/browser/runtime/runtime-browser-contracts'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  clearClientHostedBrowserCloseIntents,
  recordClientHostedBrowserCloseIntents
} from '@/runtime/browser/closing/client-hosted-browser-close-intents'
import {
  bumpDefaultBrowserProfileEpoch,
  getBrowserProfileHostId,
  getBrowserSettingsHostId,
  getDefaultBrowserProfileEpoch,
  markDefaultBrowserProfileSynced,
  updateDefaultBrowserProfileForHost
} from './browser-host-state'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

export async function persistDefaultBrowserProfileOnHost(
  hostId: ExecutionHostId,
  profileId: string | null
): Promise<'persisted' | 'unsupported' | 'invalid_profile' | 'failed'> {
  const normalized = !profileId || profileId === 'default' ? null : profileId
  const parsedHostId = parseExecutionHostId(hostId)
  if (parsedHostId?.kind === 'runtime') {
    try {
      await callRuntimeRpc<BrowserProfileSetDefaultResult>(
        { kind: 'environment', environmentId: parsedHostId.environmentId },
        'browser.profileSetDefault',
        { profileId: normalized },
        { timeoutMs: 15_000 }
      )
      return 'persisted'
    } catch (error) {
      if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
        return 'unsupported'
      }
      return hasRuntimeRpcErrorCode(error, 'invalid_argument') ? 'invalid_profile' : 'failed'
    }
  }
  if (typeof window.api.browser?.sessionSetDefaultProfile !== 'function') {
    return 'unsupported'
  }
  try {
    const updated = await window.api.browser.sessionSetDefaultProfile({ profileId: normalized })
    return updated ? 'persisted' : 'invalid_profile'
  } catch {
    return 'failed'
  }
}

export function createBrowserHostActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<
  BrowserSlice,
  | 'recordClientHostedBrowserCloseIntents'
  | 'clearClientHostedBrowserCloseIntents'
  | 'setBrowserSessionHostId'
  | 'setDefaultBrowserSessionProfileId'
> {
  return {
    recordClientHostedBrowserCloseIntents: (closes) => {
      set((s) => {
        const next = recordClientHostedBrowserCloseIntents(
          s.clientHostedBrowserCloseIntentsByEnvironment,
          closes,
          Date.now()
        )
        return next ? { clientHostedBrowserCloseIntentsByEnvironment: next } : s
      })
    },

    clearClientHostedBrowserCloseIntents: (environmentId, browserPageIds) => {
      set((s) => {
        const next = clearClientHostedBrowserCloseIntents(
          s.clientHostedBrowserCloseIntentsByEnvironment,
          { environmentId, browserPageIds, now: Date.now() }
        )
        return next ? { clientHostedBrowserCloseIntentsByEnvironment: next } : s
      })
    },

    setBrowserSessionHostId: async (hostId) => {
      const parsed = parseExecutionHostId(hostId)
      if (!parsed) {
        return
      }
      const nextHostId = parsed.id
      set((s) => ({
        browserSessionHostIdOverride: nextHostId,
        browserSessionProfiles: s.browserSessionProfilesByHostId[nextHostId] ?? [],
        browserSessionImportState: null,
        detectedBrowsers: [],
        detectedBrowsersLoaded: false,
        detectedBrowsersHost: null
      }))
      await Promise.all([get().fetchBrowserSessionProfiles(), get().fetchDetectedBrowsers()])
    },

    // An SSH host's pages use this computer's default pick, so picking one there sets that.
    setDefaultBrowserSessionProfileId: async (profileId) => {
      const hostId = getBrowserProfileHostId(getBrowserSettingsHostId(get()))
      const normalized = !profileId || profileId === 'default' ? null : profileId
      const epoch = bumpDefaultBrowserProfileEpoch(hostId)
      const outcome = await persistDefaultBrowserProfileOnHost(hostId, normalized)
      if (outcome === 'persisted') {
        markDefaultBrowserProfileSynced(hostId)
      }
      if (
        (outcome !== 'persisted' && outcome !== 'unsupported') ||
        getDefaultBrowserProfileEpoch(hostId) !== epoch
      ) {
        return
      }
      await updateDefaultBrowserProfileForHost(get, hostId, () => normalized)
    }
  }
}
