import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '../../../store/index'
import {
  shouldRestoreWebRuntimeSessionWorkspaceSelection,
  type WebRuntimeSessionWorkspaceSelection
} from './web-runtime-session-workspace-routing'

export type WebRuntimeSessionWorkspaceSelectionRollback = {
  previous: WebRuntimeSessionWorkspaceSelection
  previousRepoId: string | null
  applied: WebRuntimeSessionWorkspaceSelection
  appliedRepoId: string | null
}

export function selectWebRuntimeSessionWorktree(
  worktreeId: string,
  environmentId: string
): WebRuntimeSessionWorkspaceSelectionRollback {
  const previous = readActiveWorkspaceSelection()
  const previousRepoId = useAppStore.getState().activeRepoId
  const executionHostId = toRuntimeExecutionHostId(environmentId)
  useAppStore.getState().setActiveWorktree(worktreeId, executionHostId)
  return {
    previous,
    previousRepoId,
    applied: { worktreeId, executionHostId },
    appliedRepoId: useAppStore.getState().activeRepoId
  }
}

function readActiveWorkspaceSelection(): WebRuntimeSessionWorkspaceSelection {
  const state = useAppStore.getState()
  return {
    worktreeId: state.activeWorktreeId ?? null,
    executionHostId: state.activeWorkspaceExecutionHostId ?? null
  }
}

export function restoreActiveWorkspaceSelection(
  rollback: WebRuntimeSessionWorkspaceSelectionRollback
): void {
  if (
    !shouldRestoreWebRuntimeSessionWorkspaceSelection({
      ...rollback,
      current: readActiveWorkspaceSelection()
    })
  ) {
    return
  }
  const state = useAppStore.getState()
  const { previous, previousRepoId } = rollback
  // Why: clearing the workspace keeps activeRepoId, so a rollback to none restores the create's repo move unless the user picked a repo since.
  const restoreRepo = previous.worktreeId === null && state.activeRepoId === rollback.appliedRepoId
  runAsAutomaticWorkspaceOpen(() =>
    state.setActiveWorktree(
      previous.worktreeId,
      previous.executionHostId ?? undefined,
      restoreRepo
        ? { stateTransition: () => ({ patch: { activeRepoId: previousRepoId }, activate: true }) }
        : undefined
    )
  )
}

export function selectWebRuntimeSessionBrowserWorktree(
  worktreeId: string,
  environmentId: string
): void {
  const state = useAppStore.getState()
  if (
    state.activeWorktreeId !== worktreeId ||
    state.activeWorkspaceExecutionHostId !== toRuntimeExecutionHostId(environmentId)
  ) {
    state.setActiveWorktree(worktreeId, toRuntimeExecutionHostId(environmentId))
  }
}
