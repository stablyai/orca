import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { CreatedWorktreeResult } from './worktree-create-payload'
import type { AppState } from '@/store/types'
import { showLocalBaseRefUpdateSuggestionToast } from '@/components/sidebar/workspace-creation/base-ref-update/local-base-ref-suggestion-toast'
import { requestWorktreeBaseFallbackNotice } from '@/store/slices/worktrees/create/worktree-base-fallback-notice'
import { showStaleBaseFetchToast } from './stale-base-fetch-toast'
import { showLocalBaseRefRefreshToast } from './local-base-ref-refresh-toast'
import { selectOnboardingSettled } from '@/store/onboarding/onboarding-settled-gate'

type SettingsWriter = {
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  getSettings: () => GlobalSettings | null
}

function ownerSettingsWriter(owner: RuntimeClientTarget, local: SettingsWriter): SettingsWriter {
  if (owner.kind !== 'environment') {
    return local
  }
  // A host suggests keeping local main up to date only while its own switch is off.
  let saved: Partial<GlobalSettings> = { refreshLocalBaseRefOnWorktreeCreate: false }
  return {
    updateSettings: async (updates) => {
      await callRuntimeRpc(owner, 'settings.update', updates, { timeoutMs: 15_000 })
      saved = { ...saved, ...updates }
    },
    getSettings: () => {
      const settings = local.getSettings()
      return settings ? { ...settings, ...saved } : settings
    }
  }
}

/** The base-ref notices after a create; their buttons save where the create's settings live. */
export function showCreatedWorktreeBaseRefNotices(
  result: CreatedWorktreeResult,
  target: RuntimeClientTarget,
  creationHostId: ExecutionHostId,
  get: () => Pick<
    AppState,
    | 'updateSettings'
    | 'settings'
    | 'openSettingsPage'
    | 'openSettingsTarget'
    | 'persistedUIReady'
    | 'onboardingSettled'
    | 'localBaseRefSuggestionFirstSkipped'
    | 'markLocalBaseRefSuggestionFirstSkipped'
  >
): void {
  // The create already learned whether the host used its own settings; older hosts used this app's.
  const owner: RuntimeClientTarget = result.hostOwnsCreateSettings ? target : { kind: 'local' }
  const state = get()
  const writer = ownerSettingsWriter(owner, {
    updateSettings: state.updateSettings,
    getSettings: () => get().settings
  })
  // Why: downloading history needs the remote that just failed; the next create reports it again.
  if (!(result.staleBase && result.localBaseRefRefresh?.shallowHistory)) {
    showLocalBaseRefRefreshToast(result.localBaseRefRefresh, result.worktree, {
      updateSettings: writer.updateSettings,
      executionHostId: creationHostId,
      runtimeTarget: target
    })
  }
  if (result.staleBase) {
    showStaleBaseFetchToast(result.staleBase, {
      worktreeId: result.worktree.id,
      runtimeTarget: target
    })
  }
  if (result.baseFallback) {
    requestWorktreeBaseFallbackNotice(result.baseFallback)
  }
  if (!shouldShowLocalBaseRefSuggestion(result, state)) {
    return
  }
  showLocalBaseRefUpdateSuggestionToast(result.localBaseRefUpdateSuggestion, {
    ...writer,
    ...(owner.kind === 'environment' ? { settingsHostScope: owner } : {}),
    openSettingsPage: state.openSettingsPage,
    openSettingsTarget: state.openSettingsTarget
  })
}

/** New users first see this prompt the second time local main is behind, and only after onboarding settles. */
function shouldShowLocalBaseRefSuggestion(
  result: CreatedWorktreeResult,
  state: Pick<
    AppState,
    | 'persistedUIReady'
    | 'onboardingSettled'
    | 'localBaseRefSuggestionFirstSkipped'
    | 'markLocalBaseRefSuggestionFirstSkipped'
  >
): boolean {
  if (!result.localBaseRefUpdateSuggestion) {
    return true
  }
  if (!selectOnboardingSettled(state)) {
    return false
  }
  if (!state.localBaseRefSuggestionFirstSkipped) {
    state.markLocalBaseRefSuggestionFirstSkipped()
    return false
  }
  return true
}
