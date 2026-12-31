import { useCallback, useMemo, useState } from 'react'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { getHiddenExternalWorktrees as getHiddenImportedWorktrees } from '#shared/worktree/visibility/external-worktree-inbox'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  detectedWorktreesForNotice,
  type ExternalWorktreeNoticeInputs
} from './external-worktree-notice-owner'
import {
  getImportedWorktreesKeepHiddenError,
  keepImportedWorktreesHiddenCard,
  showImportedWorktreesCard,
  type ImportedWorktreeCardActionState
} from './imported-worktrees-card-actions'
import { buildImportedWorktreesCardCandidates } from './imported-worktrees-card-candidates'

const EMPTY_IMPORTED_ACTION_STATE = new Map<string, ImportedWorktreeCardActionState>()
const EMPTY_FORCE_VISIBLE_REPO_IDS = new Set<string>()

/** Worktrees made outside Orca before the project was added: show them or keep them hidden. */
export function useImportedWorktreesCard({
  repos,
  visibleReposForRows,
  detectedWorktreesByRepo,
  filterRepoIds,
  visibilitySettings,
  visibilityDefaultsByHost
}: ExternalWorktreeNoticeInputs) {
  const { updateRepo, fetchWorktrees } = appStoreActions
  const [importedWorktreeCardActionState, setImportedWorktreeCardActionState] = useState<
    Map<string, ImportedWorktreeCardActionState>
  >(EMPTY_IMPORTED_ACTION_STATE)

  const importedWorktreesByRepo = useMemo(() => {
    let forceVisibleRepoIds = EMPTY_FORCE_VISIBLE_REPO_IDS
    if (importedWorktreeCardActionState.size > 0) {
      let nextSet: Set<string> | undefined
      for (const [repoId, state] of importedWorktreeCardActionState) {
        if (state.forceVisible) {
          if (!nextSet) {
            nextSet = new Set()
          }
          nextSet.add(repoId)
        }
      }
      if (nextSet) {
        forceVisibleRepoIds = nextSet
      }
    }
    return buildImportedWorktreesCardCandidates({
      repos: visibleReposForRows,
      allRepos: repos,
      detectedWorktreesByRepo,
      filterRepoIds,
      forceVisibleRepoIds,
      settings: visibilitySettings,
      visibilityDefaultsByHost
    })
  }, [
    detectedWorktreesByRepo,
    filterRepoIds,
    importedWorktreeCardActionState,
    repos,
    visibilitySettings,
    visibilityDefaultsByHost,
    visibleReposForRows
  ])

  const setImportedWorktreeCardState = useCallback(
    (projectId: string, state: ImportedWorktreeCardActionState | null) => {
      setImportedWorktreeCardActionState((previous) => {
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

  const handleShowImportedWorktrees = useCallback(
    async (repo: Repo) => {
      const key = getRepoHostIdentity(repo)
      const hostId = getRepoExecutionHostId(repo)
      await showImportedWorktreesCard({
        projectId: repo.id,
        forceVisible: importedWorktreeCardActionState.get(key)?.forceVisible === true,
        updateRepo: (id, updates) => updateRepo(id, updates, { hostId }),
        fetchWorktrees: (id, options) =>
          fetchWorktrees(id, { ...options, executionHostId: hostId }),
        setCardState: (_, state) => setImportedWorktreeCardState(key, state)
      })
    },
    [fetchWorktrees, importedWorktreeCardActionState, setImportedWorktreeCardState, updateRepo]
  )

  const handleKeepImportedWorktreesHidden = useCallback(
    async (repo: Repo) => {
      const projectId = repo.id
      const key = getRepoHostIdentity(repo)
      const hostId = getRepoExecutionHostId(repo)
      const hasTwin = repos.some(
        (candidate) => candidate.id === projectId && getRepoExecutionHostId(candidate) !== hostId
      )
      let detected = detectedWorktreesForNotice(detectedWorktreesByRepo, repo, repos)
      // Why: baseline seeding needs authoritative hidden paths, so don't dismiss on a stale snapshot.
      if (hasTwin || detected?.authoritative !== true) {
        setImportedWorktreeCardState(key, { pending: true, error: null })
        const refreshed = await fetchWorktrees(projectId, {
          requireAuthoritative: true,
          executionHostId: hostId
        })
        if (!refreshed) {
          setImportedWorktreeCardState(key, {
            pending: false,
            error: getImportedWorktreesKeepHiddenError()
          })
          return
        }
        detected = detectedWorktreesForNotice(
          selectDetectedWorktreesByRepo(useAppStore.getState()),
          repo,
          repos
        )
      }
      if (detected?.authoritative !== true) {
        setImportedWorktreeCardState(key, {
          pending: false,
          error: getImportedWorktreesKeepHiddenError()
        })
        return
      }
      await keepImportedWorktreesHiddenCard({
        projectId,
        updateRepo: (id, updates) => updateRepo(id, updates, { hostId }),
        setCardState: (_, state) => setImportedWorktreeCardState(key, state),
        hiddenWorktreePaths: getHiddenImportedWorktrees(detected).map((worktree) => worktree.path),
        existingBaselinePaths: repo.externalWorktreeInboxBaselinePaths
      })
    },
    [detectedWorktreesByRepo, fetchWorktrees, repos, setImportedWorktreeCardState, updateRepo]
  )

  return {
    importedWorktreeCardActionState,
    importedWorktreesByRepo,
    handleShowImportedWorktrees,
    handleKeepImportedWorktreesHidden
  }
}
