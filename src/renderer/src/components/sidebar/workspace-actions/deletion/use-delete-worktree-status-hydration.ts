import { useEffect, useEffectEvent, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getTaskFolderStatus,
  taskFolderSourceControlTarget
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import { parseStatusChar } from '../../../../../../shared/git/status/git-status-porcelain-parser'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'
import {
  getTrustedStoreGitStatus,
  orderDeleteWorktreeStatusHydrationTargets
} from './delete-worktree-dirty-change-counts'

/** Routes a delete target's git reads to its owning host; null when no host can serve it. */
export function resolveDeleteTargetGitContext(
  target: Worktree,
  repos: readonly Repo[]
): RuntimeGitContext | null {
  const owner = target.hostId
    ? findRepoForHost(repos, target.repoId, { hostId: target.hostId })
    : undefined
  const ownerTarget = target.hostId
    ? ipcOrRuntimeTargetForHostId(target.hostId)
    : runtimeTargetForWorkspaceOwner(useAppStore.getState(), { workspaceId: target.id })
  if (!ownerTarget) {
    return null
  }
  return {
    target: ownerTarget,
    worktreeId: target.id,
    worktreePath: target.path,
    connectionId: target.hostId
      ? (owner?.connectionId ?? undefined)
      : (getConnectionId(target.id) ?? undefined)
  }
}

// Each task fans out to four Git reads. Keep the cap across dialog restarts.
const taskStatusSlots = new PrioritySemaphore(2)

async function readTaskChanges(
  worktree: Worktree,
  signal: AbortSignal
): Promise<GitStatusResult['entries'] | null> {
  const {
    id: worktreeId,
    hostId,
    taskFolderRoot: workspaceRoot,
    taskFolderMembers: members
  } = worktree
  const target = taskFolderSourceControlTarget(hostId)
  if (!target || !workspaceRoot || !members?.length) {
    return null
  }
  const release = await taskStatusSlots.acquire(0, signal)
  try {
    signal.throwIfAborted()
    const { repositories } = await getTaskFolderStatus(
      { target, worktreeId, hostId: hostId ?? null },
      { workspaceRoot, members }
    )
    signal.throwIfAborted()
    // A missing checkout or partial response must never appear clean.
    const checked = new Set(repositories.map((repo) => repo.memberId))
    if (
      repositories.some((repo) => repo.error !== undefined) ||
      members.some((member) => member.kind === 'git' && !checked.has(member.memberId))
    ) {
      return null
    }
    return repositories.flatMap((repo) =>
      repo.changes.map((change): GitStatusResult['entries'][number] => ({
        path: `${repo.relativePath}/${change.path}`,
        ...(change.unmerged ? { conflictStatus: 'unresolved' as const } : {}),
        status: change.untracked
          ? 'untracked'
          : parseStatusChar(change.staged ? change.indexStatus : change.worktreeStatus),
        area: change.untracked ? 'untracked' : change.staged ? 'staged' : 'unstaged'
      }))
    )
  } finally {
    release()
  }
}

const EMPTY_STATUS_BY_IDENTITY = new Map<string, GitStatusResult['entries'] | null>()

export function useDeleteWorktreeStatusHydration({
  isOpen,
  deleteTargets,
  visibleTargets,
  repoMap
}: {
  isOpen: boolean
  deleteTargets: readonly Worktree[]
  visibleTargets: readonly Worktree[]
  repoMap: ReadonlyMap<string, Repo>
}): ReadonlyMap<string, GitStatusResult['entries'] | null> {
  const repos = useAppStoreKey('repos')
  const generation = isOpen
    ? deleteTargets
        .map((target) =>
          JSON.stringify({
            identity: getWorktreeHostIdentity(target),
            isMainWorktree: target.isMainWorktree,
            taskFolderRoot: target.taskFolderRoot,
            members: target.taskFolderMembers?.map(({ memberId, checkoutPath }) => [
              memberId,
              checkoutPath
            ]),
            isFolderWorkspace: isFolderWorkspaceDelete(repoMap, target),
            context: resolveDeleteTargetGitContext(target, repos)
          })
        )
        .sort()
        .join('\n')
    : ''
  const [result, setResult] = useState<{
    generation: string
    statuses: Map<string, GitStatusResult['entries'] | null>
  }>({ generation: '', statuses: new Map() })
  const startChecks = useEffectEvent((signal: AbortSignal) => {
    const currentState = useAppStore.getState()
    const targets = orderDeleteWorktreeStatusHydrationTargets({
      targets: deleteTargets.filter(
        (target) => !target.isMainWorktree && !isFolderWorkspaceDelete(repoMap, target)
      ),
      visibleTargets,
      activeWorktreeId: currentState.activeWorktreeId,
      activeExecutionHostId: currentState.activeWorkspaceExecutionHostId
    })
    for (const target of targets) {
      const identity = getWorktreeHostIdentity(target)
      const publish = (entries: GitStatusResult['entries'] | null): void =>
        setResult((current) => ({
          generation,
          statuses: new Map(current.generation === generation ? current.statuses : []).set(
            identity,
            entries
          )
        }))
      if (target.taskFolderRoot) {
        void readTaskChanges(target, signal)
          .catch(() => null)
          .then((entries) => {
            if (!signal.aborted) {
              publish(entries)
            }
          })
        continue
      }
      const existingStatus = getTrustedStoreGitStatus(target, currentState)
      if (existingStatus) {
        publish(existingStatus)
        continue
      }
      const gitContext = resolveDeleteTargetGitContext(target, repos)
      if (!gitContext) {
        publish(null)
        continue
      }
      void getRuntimeGitStatus(gitContext, {
        admissionTier: 'background',
        origin: 'worktree-delete',
        includeLineStats: false,
        includeUpstreamStatus: false,
        signal
      })
        .then((status) => {
          if (!signal.aborted) {
            // Why: a failed read resolves with empty entries and readError; empty would read as clean.
            publish(status.readError === undefined ? status.entries : null)
          }
        })
        .catch(() => {
          if (!signal.aborted) {
            publish(null)
          }
        })
    }
  })

  // Catalog refreshes replace arrays; restart only when targets or their read routes change.
  useEffect(() => {
    setResult({ generation, statuses: new Map() })
    if (!isOpen) {
      return
    }
    const controller = new AbortController()
    startChecks(controller.signal)
    return () => {
      controller.abort()
    }
  }, [generation, isOpen])

  return result.generation === generation ? result.statuses : EMPTY_STATUS_BY_IDENTITY
}
