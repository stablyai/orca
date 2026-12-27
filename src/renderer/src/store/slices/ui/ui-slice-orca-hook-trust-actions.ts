import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { UISlice } from './ui-slice-contract'
import type { UiMutateOrcaHookTrustParams } from '../../../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import type { PersistedTrustedOrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  applyOrcaHookTrustMutation,
  isPairedRuntimeHostId,
  syncPairedHostOrcaHookTrustMutation
} from '../../../runtime/repo-hooks/remote-orca-hook-trust'
import { sanitizeTrustedOrcaHooks } from './ui-slice-hydration-sanitizers'
import type { AppStoreGet, AppStoreSet } from '../../types'

async function restoreLocalHookTrustFromHost(
  set: AppStoreSet,
  fallback: PersistedTrustedOrcaHooks
): Promise<void> {
  try {
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet === 'function') {
      const ui = await uiGet()
      set({ trustedOrcaHooks: sanitizeTrustedOrcaHooks(ui?.trustedOrcaHooks) })
      return
    }
  } catch {
    // Fall back to pre-mutation snapshot if reading host UI fails.
  }
  set({ trustedOrcaHooks: fallback })
}

function showLocalSaveError(silent?: boolean): void {
  if (silent) {
    return
  }
  toast.error(translate('worktree.archiveTrust.saveFailed', "Couldn't save orca.yaml approval."), {
    description: translate(
      'worktree.archiveTrust.saveFailedDescription',
      'Check that the repository host is reachable, then try again.'
    )
  })
}

function persistLocalHookTrustMutation(
  set: AppStoreSet,
  mutation: UiMutateOrcaHookTrustParams,
  options?: { silent?: boolean; force?: boolean }
): Promise<PersistedTrustedOrcaHooks | null> | undefined {
  const runtimeCall = typeof window !== 'undefined' ? window.api?.runtime?.call : undefined
  if (typeof runtimeCall === 'function') {
    let previousLocal: PersistedTrustedOrcaHooks = {}
    if (mutation.action === 'clear') {
      // Clear optimistically (fail-closed); approvals wait until durable persistence confirms.
      set((s) => {
        previousLocal = s.trustedOrcaHooks
        const next = applyOrcaHookTrustMutation(s.trustedOrcaHooks, mutation)
        return next === s.trustedOrcaHooks ? s : { trustedOrcaHooks: next }
      })
    } else {
      set((s) => {
        previousLocal = s.trustedOrcaHooks
        return s
      })
    }
    return runtimeCall({ method: 'ui.mutateOrcaHookTrust', params: mutation })
      .then(async (response) => {
        if (response && typeof response === 'object' && 'ok' in response && response.ok) {
          const result = 'result' in response ? response.result : undefined
          const ui =
            result &&
            typeof result === 'object' &&
            'ui' in result &&
            result.ui &&
            typeof result.ui === 'object'
              ? result.ui
              : undefined
          const persisted = sanitizeTrustedOrcaHooks(
            ui && 'trustedOrcaHooks' in ui ? ui.trustedOrcaHooks : undefined
          )
          set({ trustedOrcaHooks: persisted })
          return persisted
        }
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
      .catch(async (error) => {
        console.error('[orca-hook-trust] failed to persist local trust:', error)
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
  }
  if (options?.force && mutation.action === 'clear') {
    // Derive forced desktop clears from authoritative desktop UI so an incomplete hydrated
    // renderer map cannot delete unrelated approvals or restore revoked entries.
    let previousLocal: PersistedTrustedOrcaHooks = {}
    set((s) => {
      previousLocal = s.trustedOrcaHooks
      const next = applyOrcaHookTrustMutation(s.trustedOrcaHooks, mutation)
      return next === s.trustedOrcaHooks ? s : { trustedOrcaHooks: next }
    })
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet === 'function') {
      return uiGet()
        .then(async (ui) => {
          const persisted = sanitizeTrustedOrcaHooks(ui?.trustedOrcaHooks)
          const next = applyOrcaHookTrustMutation(persisted, mutation)
          if (next === persisted) {
            set({ trustedOrcaHooks: persisted })
            return persisted
          }
          await window.api.ui.set({ trustedOrcaHooks: next })
          set({ trustedOrcaHooks: next })
          return next
        })
        .catch(async (error) => {
          console.error('[orca-hook-trust] failed to persist local trust:', error)
          await restoreLocalHookTrustFromHost(set, previousLocal)
          showLocalSaveError(options?.silent)
          return null
        })
    }
    const nextFallback = applyOrcaHookTrustMutation(previousLocal, mutation)
    if (nextFallback === previousLocal) {
      return Promise.resolve(previousLocal)
    }
    return window.api.ui
      .set({ trustedOrcaHooks: nextFallback })
      .then(() => nextFallback)
      .catch(async (error) => {
        console.error('[orca-hook-trust] failed to persist local trust:', error)
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
  }
  let previousLocal: PersistedTrustedOrcaHooks = {}
  let nextLocal: PersistedTrustedOrcaHooks | null = null
  set((s) => {
    previousLocal = s.trustedOrcaHooks
    const next = applyOrcaHookTrustMutation(s.trustedOrcaHooks, mutation)
    if (next === s.trustedOrcaHooks) {
      return s
    }
    nextLocal = next
    return { trustedOrcaHooks: next }
  })
  if (nextLocal === null) {
    return undefined
  }
  const submitted = nextLocal
  return window.api.ui
    .set({ trustedOrcaHooks: submitted })
    .then(() => submitted)
    .catch(async (error) => {
      console.error('[orca-hook-trust] failed to persist local trust:', error)
      await restoreLocalHookTrustFromHost(set, previousLocal)
      showLocalSaveError(options?.silent)
      return null
    })
}

export function createOrcaHookTrustActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  UISlice,
  | 'trustedOrcaHooks'
  | 'markOrcaHookScriptConfirmed'
  | 'markOrcaHookRepoAlwaysTrusted'
  | 'clearOrcaHookTrustForRepo'
> {
  return {
    trustedOrcaHooks: {},
    markOrcaHookScriptConfirmed: (repoId, kind, contentHash, hostId, options) => {
      const mutation: UiMutateOrcaHookTrustParams = { action: 'confirm', repoId, kind, contentHash }
      if (isPairedRuntimeHostId(hostId)) {
        return syncPairedHostOrcaHookTrustMutation(hostId, mutation, options)
      }
      return persistLocalHookTrustMutation(set, mutation)
    },
    markOrcaHookRepoAlwaysTrusted: (repoId, hostId, options) => {
      const mutation: UiMutateOrcaHookTrustParams = { action: 'alwaysTrust', repoId }
      if (isPairedRuntimeHostId(hostId)) {
        return syncPairedHostOrcaHookTrustMutation(hostId, mutation, options)
      }
      return persistLocalHookTrustMutation(set, mutation)
    },
    clearOrcaHookTrustForRepo: (repoId, hostId, options) => {
      const mutation: UiMutateOrcaHookTrustParams = { action: 'clear', repoId }
      if (isPairedRuntimeHostId(hostId)) {
        // Also sweep any legacy pre-1.4.313 desktop trust residue whenever no local/SSH repo shares
        // this ID so relayed mobile archive checks cannot keep honoring a revoked approval.
        const hasDesktopRepoWithSameId = get().repos.some(
          (repo) => repo.id === repoId && !isPairedRuntimeHostId(getRepoExecutionHostId(repo))
        )
        const serverClear = syncPairedHostOrcaHookTrustMutation(hostId, mutation, options)
        if (hasDesktopRepoWithSameId) {
          return serverClear
        }
        const desktopClear = persistLocalHookTrustMutation(set, mutation, {
          silent: options?.silent,
          force: true
        })
        return Promise.all([serverClear, desktopClear ?? Promise.resolve({})]).then(
          ([serverResult, desktopResult]) =>
            serverResult !== null && desktopResult !== null ? serverResult : null
        )
      }
      return persistLocalHookTrustMutation(set, mutation, options)
    }
  }
}
