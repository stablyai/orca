import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { BrowserSlice } from '../browser-slice-contract'
import { runKeyedSerializedOperation } from '../../../../../../shared/concurrency/keyed-serialized-operations'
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
  getDefaultBrowserProfileChange,
  getDefaultBrowserProfileEpoch,
  getDefaultBrowserProfileForHost,
  setDefaultBrowserProfileSynced,
  updateDefaultBrowserProfileForHost
} from './browser-host-state'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { AppStoreGet, AppStoreSet } from '../../../types'

const hostPersistQueues = new Map<string, Promise<void>>()

export function persistDefaultBrowserProfileOnHost(
  hostId: ExecutionHostId,
  profileId: string | null,
  expectedEpoch?: number
): Promise<'persisted' | 'unsupported' | 'invalid_profile' | 'failed' | 'stale'> {
  return runKeyedSerializedOperation(hostPersistQueues, hostId, async () => {
    if (expectedEpoch !== undefined && getDefaultBrowserProfileEpoch(hostId) !== expectedEpoch) {
      return 'stale'
    }
    const normalized = !profileId || profileId === 'default' ? null : profileId
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'runtime') {
      const change = getDefaultBrowserProfileChange(hostId)
      try {
        await callRuntimeRpc(
          { kind: 'environment', environmentId: parsed.environmentId },
          'browser.profileSetDefault',
          { profileId: normalized },
          { timeoutMs: 15_000 }
        )
        // A newer notification owns the refresh, even when its list beats this reply.
        return change === getDefaultBrowserProfileChange(hostId) ? 'persisted' : 'stale'
      } catch (error) {
        if (change !== getDefaultBrowserProfileChange(hostId)) {
          return 'stale'
        }
        if (isMethodMissing(error, HOSTS_BEFORE.v1_4_315)) {
          return 'unsupported'
        }
        return hasRuntimeRpcErrorCode(error, 'invalid_argument') ? 'invalid_profile' : 'failed'
      }
    }
    const setLocal = window.api.browser?.sessionSetDefaultProfile
    if (typeof setLocal !== 'function') {
      return 'unsupported'
    }
    return setLocal({ profileId: normalized }).then(
      (ok) => (ok ? 'persisted' : 'invalid_profile'),
      () => 'failed'
    )
  })
}

export function createBrowserHostActions(
  set: AppStoreSet,
  get: AppStoreGet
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
      const outcome = await persistDefaultBrowserProfileOnHost(hostId, normalized, epoch)
      const ok = outcome === 'persisted' || outcome === 'unsupported'
      if (!ok || getDefaultBrowserProfileEpoch(hostId) !== epoch) {
        return
      }
      const saving = bumpDefaultBrowserProfileEpoch(hostId)
      if (outcome === 'persisted' && parseExecutionHostId(hostId)?.kind === 'runtime') {
        setDefaultBrowserProfileSynced(hostId, 'pending')
      }
      const change = getDefaultBrowserProfileChange(hostId)
      const current = () =>
        getDefaultBrowserProfileEpoch(hostId) === saving &&
        getDefaultBrowserProfileChange(hostId) === change
      await updateDefaultBrowserProfileForHost(get, hostId, (saved) =>
        current() ? normalized : saved
      )
      if (current() && getDefaultBrowserProfileForHost(get(), hostId) === normalized) {
        setDefaultBrowserProfileSynced(hostId, outcome === 'persisted')
      }
    }
  }
}
