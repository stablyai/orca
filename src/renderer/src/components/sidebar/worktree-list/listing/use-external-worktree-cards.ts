import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import { detectedWorktreesForNotice } from './external-worktree-notice-owner'
import { useCallback, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getImportedWorktreesKeepHiddenError,
  keepImportedWorktreesHiddenCard,
  showImportedWorktreesCard,
  type ImportedWorktreeCardActionState
} from './imported-worktrees-card-actions'
import {
  buildImportedWorktreesCardCandidates,
  getExternalWorktreeNoticeFilterRepoIds
} from './imported-worktrees-card-candidates'
import { getHiddenExternalWorktrees as getHiddenImportedWorktrees } from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import {
  suppressNewExternalWorktreeInbox,
  type NewExternalWorktreesInboxActionState
} from './new-external-worktrees-inbox-actions'
import { buildNewExternalWorktreesInboxCandidates } from './new-external-worktrees-inbox-candidates'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

const EMPTY_IMPORTED_ACTION_STATE = new Map<string, ImportedWorktreeCardActionState>()
const EMPTY_INBOX_ACTION_STATE = new Map<string, NewExternalWorktreesInboxActionState>()
const EMPTY_FORCE_VISIBLE_REPO_IDS = new Set<string>()

export function useSidebarExternalWorktreeCards(args: {
  repos: readonly Repo[]
  visibleReposForRows: readonly Repo[]
  detectedWorktreesByRepo: AppState['detectedWorktreesByRepo']
  filterRepoIds: readonly string[]
}) {
  const { repos, visibleReposForRows, detectedWorktreesByRepo } = args
  const filterRepoIds = useMemo(
    () => getExternalWorktreeNoticeFilterRepoIds(args.filterRepoIds, repos),
    [args.filterRepoIds, repos]
  )
  const { updateRepo, fetchWorktrees } = appStoreActions
  const worktreeVisibilityDefaults = useAppStoreKey(
    'settings',
    (settings) => settings?.worktreeVisibilityDefaults
  )
  const visibilitySettings = useMemo(
    () => (worktreeVisibilityDefaults !== undefined ? { worktreeVisibilityDefaults } : null),
    [worktreeVisibilityDefaults]
  )
  const visibilityDefaultsByHost = useAppStoreKey('worktreeVisibilityDefaultsByHost')
  const [importedWorktreeCardActionState, setImportedWorktreeCardActionState] = useState<
    Map<string, ImportedWorktreeCardActionState>
  >(EMPTY_IMPORTED_ACTION_STATE)
  const [newExternalWorktreeInboxActionState, setNewExternalWorktreeInboxActionState] =
    useState<Map<string, NewExternalWorktreesInboxActionState>>(EMPTY_INBOX_ACTION_STATE)
  const [suppressExternalWorktreeInboxRepoKey, setSuppressExternalWorktreeInboxRepoKey] = useState<
    string | null
  >(null)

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
      let detected = detectedWorktreesForNotice(detectedWorktreesByRepo[projectId], repo, repos)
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
          selectDetectedWorktreesByRepo(useAppStore.getState())[projectId],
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
    importedWorktreeCardActionState,
    newExternalWorktreeInboxActionState,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo,
    suppressExternalWorktreeInboxRepoKey,
    setSuppressExternalWorktreeInboxRepoKey,
    handleShowImportedWorktrees,
    handleKeepImportedWorktreesHidden,
    handleOpenSuppressExternalWorktreeInbox,
    handleConfirmSuppressExternalWorktreeInbox
  }
}
