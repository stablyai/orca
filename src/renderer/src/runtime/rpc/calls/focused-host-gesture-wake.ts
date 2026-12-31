import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { getActiveWorkspaceOwnerTarget } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { provideFocusedHostEnvironmentId } from './runtime-rpc-background-read'

function focusedEnvironmentId(state: AppState): string | null {
  const owner = getActiveWorkspaceOwnerTarget(state)
  return owner?.kind === 'environment' ? owner.environmentId : null
}

function isWslHost(state: AppState, environmentId: string): boolean {
  return (
    parseRelayedWslHostEnvironmentId(environmentId) !== null ||
    state.runtimeEnvironments.some(
      (environment) => environment.id === environmentId && isWslHostRuntimeEnvironment(environment)
    )
  )
}

function wslHostOrNull(state: AppState, environmentId: string | null): string | null {
  return environmentId !== null && isWslHost(state, environmentId) ? environmentId : null
}

let ignoreGestureSoFar = (): void => {}

/** The user is closing a tab of `worktreeId`: that click or key must not boot a stopped distro for
 *  the tab shown next. Call it as the act happens; later it would void a newer one. */
export function noteUserClosesTab(worktreeId: string | undefined): void {
  if (worktreeId && useAppStore.getState().activeWorktreeId === worktreeId) {
    ignoreGestureSoFar()
  }
}

/** Lets a gesture's wake find the focused workspace's host without rpc calls importing the store.
 *  A WSL host Orca itself switched to counts only from the user's next act: the last click was
 *  made elsewhere, and would boot a stopped distro. */
export function installFocusedHostGestureWake(): () => void {
  let untouchedHost: string | null = null
  let { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  let focusedHost = focusedEnvironmentId(useAppStore.getState())
  const noteSwitch = (): void => {
    const state = useAppStore.getState()
    if (
      state.activeWorktreeId === activeWorktreeId &&
      state.activeWorkspaceExecutionHostId === activeWorkspaceExecutionHostId
    ) {
      return
    }
    const previousHost = focusedHost
    activeWorktreeId = state.activeWorktreeId
    activeWorkspaceExecutionHostId = state.activeWorkspaceExecutionHostId
    focusedHost = focusedEnvironmentId(state)
    if (!isAutomaticWorkspaceOpen()) {
      untouchedHost = null
    } else if (focusedHost !== previousHost) {
      untouchedHost = wslHostOrNull(state, focusedHost)
    }
  }
  ignoreGestureSoFar = () => {
    noteSwitch()
    untouchedHost = wslHostOrNull(useAppStore.getState(), focusedHost)
  }
  const unsubscribeStore = subscribeAppStoreKeys(
    ['activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    noteSwitch
  )
  // Picking the workspace Orca opened changes no store field.
  const unsubscribeActivation = onWorkspaceActivation(() => {
    if (!isAutomaticWorkspaceOpen()) {
      untouchedHost = null
    }
  })
  const noteInput = (event: Event): void => {
    // A held close shortcut repeats; that is no new act.
    if (event.isTrusted && !('repeat' in event && event.repeat === true)) {
      untouchedHost = null
    }
  }
  window.addEventListener('pointerdown', noteInput, true)
  window.addEventListener('keydown', noteInput, true)
  provideFocusedHostEnvironmentId(() => {
    // A store listener that ran before this one may already be calling.
    noteSwitch()
    const host = focusedEnvironmentId(useAppStore.getState())
    return host === untouchedHost ? null : host
  })
  return () => {
    ignoreGestureSoFar = () => {}
    unsubscribeStore()
    unsubscribeActivation()
    window.removeEventListener('pointerdown', noteInput, true)
    window.removeEventListener('keydown', noteInput, true)
    provideFocusedHostEnvironmentId(() => null)
  }
}
