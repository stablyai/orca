import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  PtyListedSession,
  PtySessionListScope
} from '../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../ownership/worktree-runtime-owner'
import { resolveIndexedRepoOwner } from '../ownership/repo-owner-index'
import { resolveIndexedWorktreeOwner } from '../ownership/worktree-runtime-owner-index'
import {
  resolveWorktreeOperationRouteResult,
  type WorktreeOperationRouteState
} from '../ownership/worktree-operation-route'

/** Desktop inventory calls exist only in the Electron renderer. */
export const canInspectAgentActivationInventory = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.api?.runtime?.call === 'function' &&
  typeof window.api?.pty?.listSessions === 'function'

/** Only a reachable execution-owner route can authorize activation from its inventory. */
export function resolveActivationPtyListScope(
  state: WorktreeOperationRouteState,
  worktreeId: string
): PtySessionListScope | undefined {
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return { connectionId: null }
  }
  const resolution = resolveWorktreeOperationRouteResult(state, worktreeId)
  if (resolution.kind === 'missing' && !runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)) {
    const repo = resolveIndexedRepoOwner(state.repos, getRepoIdFromWorktreeId(worktreeId))
    const worktree = resolveIndexedWorktreeOwner(state.worktreesByRepo, worktreeId)
    // A known native repo remains usable while the unrelated runtime catalog hydrates.
    if (
      repo.kind === 'resolved' &&
      !(state.activeWorktreeId === worktreeId && state.activeWorkspaceExecutionHostId) &&
      (worktree.kind === 'missing' ||
        (worktree.kind === 'resolved' &&
          !worktree.owner.hostId &&
          !worktree.owner.runtimeOwnerEnvironmentId)) &&
      !repo.owner.connectionId &&
      (!repo.owner.executionHostId || repo.owner.executionHostId === 'local')
    ) {
      return { connectionId: null }
    }
  }
  if (resolution.kind !== 'resolved' || resolution.route.runtimeEnvironmentId) {
    return undefined
  }
  const host = parseExecutionHostId(resolution.route.executionHostId)
  if (!host || host.kind === 'runtime') {
    // Paired hosts own their activation; a client inventory cannot authorize a writer there.
    return undefined
  }
  return { connectionId: host.kind === 'ssh' ? host.targetId : null }
}

/** An unavailable execution host cannot be replaced with the client's diagnostic inventory. */
export async function listActivationPtySessions(
  state: WorktreeOperationRouteState,
  worktreeId: string
): Promise<PtyListedSession[]> {
  const scope = resolveActivationPtyListScope(state, worktreeId)
  if (!scope) {
    throw new Error('Activation PTY inventory is unverifiable: no execution-owner route')
  }
  return window.api.pty.listSessions(scope)
}
