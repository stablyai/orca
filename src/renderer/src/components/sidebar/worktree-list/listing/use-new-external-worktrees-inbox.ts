import { useCallback, useMemo, useState } from 'react'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { appStoreActions } from '@/store/actions'
import type { ExternalWorktreeNoticeInputs } from './external-worktree-notice-owner'
import {
  suppressNewExternalWorktreeInbox,
  type NewExternalWorktreesInboxActionState
} from './new-external-worktrees-inbox-actions'
import { buildNewExternalWorktreesInboxCandidates } from './new-external-worktrees-inbox-candidates'

const EMPTY_INBOX_ACTION_STATE = new Map<string, NewExternalWorktreesInboxActionState>()

/** Worktrees made outside Orca since then: list them, or stop listing them for a project. */
export function useNewExternalWorktreesInbox({
  repos,
  visibleReposForRows,
  detectedWorktreesByRepo,
  filterRepoIds,
  visibilitySettings,
  visibilityDefaultsByHost
}: ExternalWorktreeNoticeInputs) {
  const { updateRepo } = appStoreActions
  const [newExternalWorktreeInboxActionState, setNewExternalWorktreeInboxActionState] =
    useState<Map<string, NewExternalWorktreesInboxActionState>>(EMPTY_INBOX_ACTION_STATE)
  const [suppressExternalWorktreeInboxRepoKey, setSuppressExternalWorktreeInboxRepoKey] = useState<
    string | null
  >(null)

  const newExternalWorktreesInboxByRepo = useMemo(
    () =>
      buildNewExternalWorktreesInboxCandidates({
        repos: visibleReposForRows,
        allRepos: repos,
        detectedWorktreesByRepo,
        filterRepoIds,
        settings: visibilitySettings,
        visibilityDefaultsByHost
      }),
    [
      detectedWorktreesByRepo,
      filterRepoIds,
      repos,
      visibilitySettings,
      visibilityDefaultsByHost,
      visibleReposForRows
    ]
  )

  const setNewExternalWorktreeInboxState = useCallback(
    (projectId: string, state: NewExternalWorktreesInboxActionState | null) => {
      setNewExternalWorktreeInboxActionState((previous) => {
        const next = new Map(previous)
        if (state) {
          next.set(projectId, state)
        } else {
          next.delete(projectId)
        }
        return next
      })
    },
    []
  )

  const handleOpenSuppressExternalWorktreeInbox = useCallback((repo: Repo) => {
    setSuppressExternalWorktreeInboxRepoKey(getRepoHostIdentity(repo))
  }, [])

  const handleConfirmSuppressExternalWorktreeInbox = useCallback(async () => {
    if (!suppressExternalWorktreeInboxRepoKey) {
      return
    }
    const key = suppressExternalWorktreeInboxRepoKey
    const repo = repos.find((candidate) => getRepoHostIdentity(candidate) === key)
    if (!repo) {
      setSuppressExternalWorktreeInboxRepoKey(null)
      return
    }
    const inboxWorktrees = newExternalWorktreesInboxByRepo.get(key)?.inboxWorktrees ?? []
    const suppressed = await suppressNewExternalWorktreeInbox({
      projectId: repo.id,
      repo,
      worktreePaths: inboxWorktrees.map((worktree) => worktree.path),
      updateRepo: (id, updates) =>
        updateRepo(id, updates, { hostId: getRepoExecutionHostId(repo) }),
      setInboxState: (_, state) => setNewExternalWorktreeInboxState(key, state)
    })
    if (suppressed) {
      setSuppressExternalWorktreeInboxRepoKey((current) => (current === key ? null : current))
    }
  }, [
    newExternalWorktreesInboxByRepo,
    repos,
    setNewExternalWorktreeInboxState,
    suppressExternalWorktreeInboxRepoKey,
    updateRepo
  ])

  return {
    newExternalWorktreeInboxActionState,
    newExternalWorktreesInboxByRepo,
    suppressExternalWorktreeInboxRepoKey,
    setSuppressExternalWorktreeInboxRepoKey,
    handleOpenSuppressExternalWorktreeInbox,
    handleConfirmSuppressExternalWorktreeInbox
  }
}
