import { useEffect, useEffectEvent, useState } from 'react'
import { useAppStore } from '@/store'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type {
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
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

const EMPTY_STATUS_BY_IDENTITY = new Map<string, GitStatusResult['entries'] | null>()
const EMPTY_UPSTREAM_BY_IDENTITY = new Map<string, GitUpstreamStatus | null>()

export type DeleteWorktreeStatusHydrationResult = {
  gitStatusByWorktreeIdentity: ReadonlyMap<string, GitStatusResult['entries'] | null>
  /** Host-routed upstream status per worktree identity; null means checked/unavailable without upstream metadata. */
  upstreamStatusByWorktreeIdentity: ReadonlyMap<string, GitUpstreamStatus | null>
}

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
}): DeleteWorktreeStatusHydrationResult {
  const repos = useAppStore((state) => state.repos)
  const generation = isOpen
    ? deleteTargets
        .map((target) =>
          JSON.stringify({
            identity: getWorktreeHostIdentity(target),
            isMainWorktree: target.isMainWorktree,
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
    upstreams: Map<string, GitUpstreamStatus | null>
  }>({ generation: '', statuses: new Map(), upstreams: new Map() })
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
      const publish = (
        entries: GitStatusResult['entries'] | null,
        upstream: GitUpstreamStatus | null
      ): void =>
        setResult((current) => ({
          generation,
          statuses: new Map(current.generation === generation ? current.statuses : []).set(
            identity,
            entries
          ),
          upstreams: new Map(current.generation === generation ? current.upstreams : []).set(
            identity,
            upstream
          )
        }))
      const existingStatus = getTrustedStoreGitStatus(target, currentState)
      const cachedLocalUpstream = target.hostId
        ? undefined
        : currentState.remoteStatusesByWorktree[target.id]
      if (existingStatus && cachedLocalUpstream) {
        publish(existingStatus, cachedLocalUpstream)
        continue
      }
      const gitContext = resolveDeleteTargetGitContext(target, repos)
      if (!gitContext) {
        publish(existingStatus ?? null, cachedLocalUpstream ?? null)
        continue
      }
      void getRuntimeGitStatus(gitContext, {
        admissionTier: 'background',
        includeLineStats: false,
        signal
      })
        .then((status) => {
          if (!signal.aborted) {
            // Why: a failed read resolves with empty entries and readError; empty would read as clean.
            const entries =
              status.readError === undefined ? status.entries : (existingStatus ?? null)
            const upstream =
              status.readError === undefined
                ? (status.upstreamStatus ?? cachedLocalUpstream ?? null)
                : (cachedLocalUpstream ?? null)
            publish(entries, upstream)
          }
        })
        .catch(() => {
          if (!signal.aborted) {
            publish(existingStatus ?? null, cachedLocalUpstream ?? null)
          }
        })
    }
  })

  // Catalog refreshes replace arrays; restart only when targets or their read routes change.
  useEffect(() => {
    setResult({ generation, statuses: new Map(), upstreams: new Map() })
    if (!isOpen) {
      return
    }
    const controller = new AbortController()
    startChecks(controller.signal)
    return () => {
      controller.abort()
    }
  }, [generation, isOpen])

  if (result.generation !== generation) {
    return {
      gitStatusByWorktreeIdentity: EMPTY_STATUS_BY_IDENTITY,
      upstreamStatusByWorktreeIdentity: EMPTY_UPSTREAM_BY_IDENTITY
    }
  }
  return {
    gitStatusByWorktreeIdentity: result.statuses,
    upstreamStatusByWorktreeIdentity: result.upstreams
  }
}
