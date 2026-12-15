import type {
  MultiRepoRepositoryStatus,
  MultiRepoWorkspaceStatusSnapshot
} from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { Translate } from '@/i18n/use-translate'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { useState, useCallback, useEffect } from 'react'
import { clearRetriedFailures, type TaskFolderActionFailure } from './task-folder-action-failure'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { subscribeWorktreeCommitDraftRetirement } from '@/lib/source-control/drafts/source-control-commit-draft-session'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'

type ReviewSession = {
  scope: string
  drafts: Record<string, { message: string; reviewed: string }>
  excluded: Record<string, boolean>
  omitted: Record<string, Set<string>>
  running: 'commit' | 'push' | null
  actionFailures: TaskFolderActionFailure[]
}

// Sidebar changes unmount the panel. Keep selections and in-flight locks with the task.
const pendingActions = new Map<string, StoreApi<ReviewSession>>()
const sessions = new BoundedMap<
  string,
  { store: StoreApi<ReviewSession>; route: TaskFolderSourceControlRoute }
>({ maxEntries: 128 })

subscribeWorktreeCommitDraftRetirement((worktreeId, hostId) => {
  for (const [key, { route }] of sessions.entries()) {
    if (
      route.worktreeId === worktreeId &&
      (!hostId || (route.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId)
    ) {
      sessions.delete(key)
    }
  }
})

export function taskFolderReviewSession(
  route: TaskFolderSourceControlRoute,
  taskFolderId: string
): StoreApi<ReviewSession> {
  const key = JSON.stringify([
    route.hostId ?? LOCAL_EXECUTION_HOST_ID,
    route.worktreeId,
    taskFolderId
  ])
  const pending = pendingActions.get(key)
  if (pending) {
    return pending
  }
  const existing = sessions.get(key)
  if (existing) {
    return existing.store
  }
  const store = createStore<ReviewSession>(() => ({
    scope: 'all',
    drafts: {},
    excluded: {},
    omitted: {},
    running: null,
    actionFailures: []
  }))
  store.subscribe(({ running }, previous) => {
    if (running && !previous.running) {
      pendingActions.set(key, store)
    } else if (!running && previous.running && pendingActions.get(key) === store) {
      pendingActions.delete(key)
      sessions.set(key, { store, route })
    }
  })
  sessions.set(key, { store, route })
  return store
}

/** Retrying the anchor repo from its own commit area supersedes its batch failure. */
export function useAnchorRetryClearsFailure(
  session: StoreApi<ReviewSession>,
  anchorCheckoutPath: string,
  anchorActionInFlight: 'commit' | 'push' | undefined
): void {
  useEffect(() => {
    if (anchorActionInFlight) {
      session.setState((prev) => ({
        actionFailures: clearRetriedFailures(prev.actionFailures, anchorActionInFlight, [
          anchorCheckoutPath
        ])
      }))
    }
  }, [anchorActionInFlight, anchorCheckoutPath, session])
}

export function taskFolderReviewPlan(
  members: readonly TaskFolderMemberCheckout[],
  snapshot: MultiRepoWorkspaceStatusSnapshot | null,
  { scope, excluded, omitted }: Pick<ReviewSession, 'scope' | 'excluded' | 'omitted'>,
  t: Translate
) {
  const repositories = !snapshot ? [] : repositoriesWithMissingMembers(members, snapshot, t)
  const batch = scope === 'all'
  const targets = repositories.filter((repo) =>
    batch ? !excluded[repo.rootPath] : scope === repo.rootPath
  )
  const stagedOnly = targets.some((repo) => repo.changes.some((change) => change.staged))
  const plan = targets
    .map((repo) => ({
      repo,
      paths: repo.changes
        .filter((change) =>
          stagedOnly ? change.staged : !omitted[repo.rootPath]?.has(change.path)
        )
        .map((change) => change.path)
    }))
    .filter((entry) => entry.paths.length > 0)
  const fileCount = plan.reduce((sum, entry) => sum + entry.paths.length, 0)
  const legacy = repositories.some((repo) => !repo.error && !repo.statusToken)
  const warning = reviewWarning(legacy, targets, t)
  const fingerprint = JSON.stringify(
    plan.map(({ repo, paths }) => [repo.rootPath, repo.statusToken, paths])
  )
  return { repositories, batch, targets, stagedOnly, plan, fileCount, legacy, warning, fingerprint }
}

function reviewWarning(
  legacy: boolean,
  targets: MultiRepoRepositoryStatus[],
  t: Translate
): string | null {
  if (legacy) {
    return t(
      'sourceControl.multiRepo.upgradeActions',
      'Update Orca on the host to commit and push safely.'
    )
  }
  if (targets.some((repo) => repo.error)) {
    return t(
      'sourceControl.multiRepo.unavailableWarning',
      'Refresh or exclude unavailable repositories to continue.'
    )
  }
  if (targets.some((repo) => !repo.branch)) {
    return t('sourceControl.multiRepo.detached', 'Check out a branch before committing or pushing.')
  }
  if (targets.some((repo) => repo.changes.some((change) => change.unmerged))) {
    return t(
      'sourceControl.multiRepo.hasConflicts',
      'Resolve merge conflicts before committing or pushing.'
    )
  }
  if (new Set(targets.map((repo) => repo.branch)).size > 1) {
    return t(
      'sourceControl.multiRepo.mixedBranches',
      'Branches differ. Select one repository or align the branches to continue.'
    )
  }
  return null
}

function repositoriesWithMissingMembers(
  members: readonly TaskFolderMemberCheckout[],
  snapshot: MultiRepoWorkspaceStatusSnapshot,
  t: Translate
): MultiRepoRepositoryStatus[] {
  const reported = new Map(snapshot.repositories.map((repo) => [repo.rootPath, repo]))
  return members
    .filter((member) => member.kind === 'git')
    .map((member): MultiRepoRepositoryStatus => {
      const repo = reported.get(member.checkoutPath)
      if (repo && !/^(ENOENT|ENOTDIR|The member checkout is unavailable)/.test(repo.error ?? '')) {
        return { ...repo, baseRef: repo.baseRef ?? member.baseRef }
      }
      return {
        rootPath: member.checkoutPath,
        relativePath: member.relativePath,
        memberId: member.memberId,
        displayName: member.displayName,
        branch: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        changes: [],
        error: t(
          'sourceControl.multiRepo.missingCheckout',
          'Restore the original checkout at {{path}}, then refresh.',
          { path: member.checkoutPath }
        )
      }
    })
}

export function canPublishMember(repo: MultiRepoRepositoryStatus): boolean {
  return !repo.error && !!repo.branch && !repo.changes.some((change) => change.unmerged)
}

export function useTaskFolderDiffs() {
  const [pendingDiffs, setPendingDiffs] = useState<Record<string, string>>({})
  const onDiffPending = useCallback((root: string, file: string, pending: boolean) => {
    setPendingDiffs((prev) => {
      const next = { ...prev }
      if (pending) {
        next[root] = file
      } else {
        delete next[root]
      }
      return next
    })
  }, [])
  return { pendingDiffs, onDiffPending }
}
