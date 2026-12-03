import path from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WindowClaim } from '../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'

export function describeWindowClaimTitle(params: {
  readonly claim: WindowClaim
  readonly store: RuntimeStore | null
  readonly pairedServerRows: PairedServerRowsProducer | null
  readonly collectRows: () => readonly Worktree[]
}): string | null {
  const { claim, store, pairedServerRows, collectRows } = params
  const resolveHostLabel = (hostId: ExecutionHostId): string | null => {
    if (hostId === LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'ssh') {
      const target = store?.getSshTargets?.().find((t) => t.id === parsed.targetId)
      return target?.label?.trim() || target?.host || parsed.targetId
    }
    const paired = pairedServerRows?.peekSnapshot()
    const server = paired?.servers.find((s) => s.hostId === hostId)
    return server?.host?.label?.trim() || (parsed?.kind === 'runtime' ? parsed.environmentId : null)
  }

  const resolveRepoName = (hostId: ExecutionHostId, repoId: string): string | null => {
    const repo = store
      ?.getRepos()
      .find((candidate) => candidate.id === repoId && getRepoExecutionHostId(candidate) === hostId)
    if (repo) {
      return repo.displayName?.trim() || path.basename(repo.path) || repo.id
    }
    const anyRepo = store?.getRepos().find((candidate) => candidate.id === repoId)
    if (anyRepo) {
      return anyRepo.displayName?.trim() || path.basename(anyRepo.path) || anyRepo.id
    }
    return null
  }

  if (claim.kind === 'project') {
    const repoName = resolveRepoName(claim.hostId, claim.repoId) ?? claim.repoId
    const hostLabel = resolveHostLabel(claim.hostId)
    return hostLabel ? `${repoName} (${hostLabel})` : repoName
  }

  if (claim.kind === 'workspace') {
    if (claim.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
      return 'Floating Terminal'
    }
    const parsedScope = parseWorkspaceKey(claim.workspaceKey)
    if (parsedScope?.type === 'folder') {
      const folder = store?.getFolderWorkspace?.(parsedScope.folderWorkspaceId)
      if (folder) {
        return folder.name?.trim() || path.basename(folder.folderPath) || claim.workspaceKey
      }
    }
    const row = collectRows().find(
      (candidate) =>
        (normalizeExecutionHostId(candidate.hostId) ?? LOCAL_EXECUTION_HOST_ID) === claim.hostId &&
        candidate.id === claim.workspaceKey
    )
    if (row) {
      const branchLabel = row.branch ? row.branch.replace(/^refs\/heads\//, '') : ''
      const workspaceLabel =
        row.displayName?.trim() || branchLabel || path.basename(row.path) || claim.workspaceKey
      const repoName = row.repoId ? resolveRepoName(claim.hostId, row.repoId) : null
      return repoName && repoName !== workspaceLabel
        ? `${repoName} · ${workspaceLabel}`
        : workspaceLabel
    }
    return claim.workspaceKey
  }

  return null
}
