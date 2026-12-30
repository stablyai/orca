import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '#shared/worktree/types'
import type { ExpectedCheckoutIdentity } from '../../orchestration/workers/checkout-identity'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'

export type ResolveTerminalLaunchScope = (
  selector: string,
  createdWorktree?: Worktree,
  options?: {
    wslUserAct?: boolean
    readOnly?: boolean
    reopensPane?: boolean
    expectedCheckout?: ExpectedCheckoutIdentity
    materializePushTarget?: boolean
  },
  resolvedWorktree?: ResolvedWorktree,
  resolvedFolder?: FolderWorkspace
) => Promise<TerminalWorkspaceLaunchScope>

/** What a create that just made or read its workspace already knows about it. */
export type TerminalWorkspaceCreationEvidence = [
  createdWorktree?: Worktree,
  resolvedWorktree?: ResolvedWorktree,
  resolvedFolder?: FolderWorkspace
]

/** A create's scope: its `wslUserAct` lets the folder check start a stopped WSL distro. */
export function resolveTerminalCreateScope(
  resolve: ResolveTerminalLaunchScope,
  selector: string,
  opts: {
    wslUserAct?: boolean
    reopensPane?: true
    expectedCheckout?: ExpectedCheckoutIdentity
    materializePushTarget?: boolean
  },
  [createdWorktree, resolvedWorktree, resolvedFolder]: TerminalWorkspaceCreationEvidence
): Promise<TerminalWorkspaceLaunchScope> {
  return resolve(
    selector,
    createdWorktree,
    {
      wslUserAct: opts.wslUserAct === true,
      reopensPane: opts.reopensPane,
      ...(opts.expectedCheckout ? { expectedCheckout: opts.expectedCheckout } : {}),
      ...(opts.materializePushTarget !== undefined
        ? { materializePushTarget: opts.materializePushTarget }
        : {})
    },
    resolvedWorktree,
    resolvedFolder
  )
}

export type ResolvedTerminalWorkspaceLaunchTarget = {
  scope: TerminalWorkspaceLaunchScope
  managedWorktree: ResolvedWorktree | null
}
