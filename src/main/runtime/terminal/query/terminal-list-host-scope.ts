import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RuntimeTerminalSummary } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type TerminalListHostScopeHost = {
  getStore(): RuntimeStore | null
  tryGetExecutionHostIdForWorktree(worktreeId: string): ExecutionHostId | null
}

export class TerminalListHostScope {
  constructor(private readonly host: TerminalListHostScopeHost) {}

  knownHostIds(
    additionalHostIds: Iterable<ExecutionHostId> = [],
    includeConfiguredHosts = true
  ): Set<ExecutionHostId> {
    const hostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    for (const hostId of this.host.getStore()?.getWorkspaceSessionHostIds?.() ?? []) {
      hostIds.add(hostId)
    }
    for (const hostId of additionalHostIds) {
      if (!/%|\s/.test(hostId)) {
        hostIds.add(hostId)
      }
    }
    if (includeConfiguredHosts) {
      for (const repo of this.host.getStore()?.getRepos?.() ?? []) {
        hostIds.add(getRepoExecutionHostId(repo))
      }
      for (const folder of this.host.getStore()?.getFolderWorkspaces?.() ?? []) {
        if (folder.executionHostId) {
          hostIds.add(folder.executionHostId)
        } else if (folder.connectionId) {
          hostIds.add(toSshExecutionHostId(folder.connectionId))
        }
      }
    }
    return hostIds
  }

  knowsHostOutside(queriedHostIds: ReadonlySet<ExecutionHostId>): boolean {
    return [...this.knownHostIds(queriedHostIds)].some((hostId) => {
      const parsed = parseExecutionHostId(hostId)
      return parsed?.kind !== 'runtime' && !queriedHostIds.has(hostId)
    })
  }

  build(
    targetWorktreeId: string | null,
    terminals: readonly RuntimeTerminalSummary[],
    worktrees: Iterable<ResolvedWorktree>,
    queriedHostIds: ReadonlySet<ExecutionHostId>
  ): { hostIds: ExecutionHostId[]; omittedHostIds: ExecutionHostId[] } {
    const known = this.knownHostIds(
      queriedHostIds,
      targetWorktreeId !== FLOATING_TERMINAL_WORKTREE_ID
    )
    let targetHost: ExecutionHostId | null = null
    for (const worktree of worktrees) {
      if (worktree.id === targetWorktreeId && worktree.hostId) {
        targetHost = worktree.hostId
      }
    }
    for (const worktree of worktrees) {
      if (
        worktree.hostId &&
        (parseExecutionHostId(targetHost ?? '')?.kind !== 'runtime' ||
          worktree.id === targetWorktreeId)
      ) {
        known.add(worktree.hostId)
      }
    }
    for (const terminal of terminals) {
      if (terminal.executionHostId) {
        known.add(terminal.executionHostId)
      }
    }
    const scoped = targetWorktreeId
      ? (targetHost ?? this.host.tryGetExecutionHostIdForWorktree(targetWorktreeId))
      : null
    if (scoped) {
      known.add(scoped)
      if (parseExecutionHostId(scoped)?.kind === 'runtime') {
        for (const folder of this.host.getStore()?.getFolderWorkspaces?.() ?? []) {
          if (
            folder.executionHostId &&
            parseExecutionHostId(folder.executionHostId)?.kind === 'runtime' &&
            folder.connectionId
          ) {
            known.delete(toSshExecutionHostId(folder.connectionId))
          }
        }
      }
    }
    if (targetWorktreeId?.startsWith('folder:')) {
      const folderId = targetWorktreeId.slice('folder:'.length)
      const folder = this.host
        .getStore()
        ?.getFolderWorkspaces?.()
        .find((candidate) => candidate.id === folderId)
      if (
        folder?.executionHostId &&
        parseExecutionHostId(folder.executionHostId)?.kind === 'runtime' &&
        folder.connectionId
      ) {
        known.delete(toSshExecutionHostId(folder.connectionId))
      }
    }
    const candidates = targetWorktreeId ? (scoped ? [scoped] : []) : [...known]
    const covered = new Set(
      candidates.filter(
        (id) => queriedHostIds.has(id) && parseExecutionHostId(id)?.kind !== 'runtime'
      )
    )
    return {
      hostIds: [...covered].sort(),
      omittedHostIds: [...known].filter((id) => !covered.has(id)).sort()
    }
  }
}
