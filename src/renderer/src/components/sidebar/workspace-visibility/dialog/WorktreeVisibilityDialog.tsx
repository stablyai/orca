import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import {
  importNewExternalWorktreeInboxPaths,
  type NewExternalWorktreesInboxActionState
} from '../../worktree-list/listing/new-external-worktrees-inbox-actions'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import {
  resolveWorktreeVisibilityHostTarget,
  useWorktreeVisibilityHostActions
} from './worktree-visibility-host-target'
import {
  finishVisibilityMutation,
  getActiveVisibilityMutation,
  startVisibilityMutation,
  type ActiveVisibilityMutation,
  useVisibilityMutationFence
} from './worktree-visibility-mutation-fence'
import type { WorktreeVisibilitySourceRow } from '../sources/worktree-visibility-source-rows'
import type { WorktreeVisibilitySourceAddResult } from '../sources/WorktreeVisibilitySourceAddForm'
import type { CustomWorktreeVisibilitySource, Repo } from '#shared/repository/repo-types'
import {
  MAX_CUSTOM_WORKTREE_VISIBILITY_SOURCES,
  effectiveCustomWorktreeSourceVisibility,
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '#shared/worktree/visibility/visibility-sources'
import {
  buildWorktreeSourcePreferenceUpdate,
  removeCustomWorktreeSourcePreference
} from '#shared/worktree/visibility/visibility-source-preferences'
import { worktreeVisibilityUpdateError } from './worktree-visibility-update-error'
import { useRepoOwnerVisibilityDefaults } from '../sources/use-repo-owner-visibility-defaults'
import {
  getLatestRepoForVisibilityScope,
  getRepoCustomWorktreeVisibilitySourceIds,
  isDuplicateWorktreeVisibilitySource
} from './worktree-visibility-repo-sources'
import { WorktreeVisibilityDialogBody } from './WorktreeVisibilityDialogBody'
import {
  createWorktreeVisibilityUseGlobalMutation,
  shouldUseGlobalWorktreeVisibility
} from './worktree-visibility-use-global'
import { createWorktreeVisibilitySourceMutation } from '../sources/worktree-visibility-source-mutation'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

export default function WorktreeVisibilityDialog(): React.JSX.Element | null {
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const repos = useAppStoreKey('repos')
  const updateRepo = appStoreActions.updateRepo
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const detectedWorktreesByRepo = useAppStore((s) => selectDetectedWorktreesByRepo(s))
  const settings = useAppStoreKey('settings')
  const [actionState, setActionState] = useState<NewExternalWorktreesInboxActionState | null>(null)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [isToggling, setIsToggling] = useState(false)
  const [listState, setListState] = useState<'checking' | 'ready' | 'failed'>('checking')
  const [hasAddSourceDraft, setHasAddSourceDraft] = useState(false)

  const isOpen = activeModal === 'worktree-visibility'
  const repoId = typeof modalData.repoId === 'string' ? modalData.repoId : ''
  const {
    detected,
    repo,
    requestedHostId,
    scope: mutationScope
  } = resolveWorktreeVisibilityHostTarget(
    { repos, settings, detectedWorktreesByRepo },
    repoId,
    modalData.hostId
  )
  const currentMutationScopeRef = useRef(mutationScope)
  const activeMutation = getActiveVisibilityMutation(mutationScope)
  const effectiveBusyPath =
    busyPath ?? (activeMutation?.kind === 'row' ? activeMutation.path : null)
  const effectivelyToggling = isToggling || activeMutation?.kind === 'toggle'
  const visibilityDefaults = useRepoOwnerVisibilityDefaults(repo)
  const removableSourceIds = useMemo(() => getRepoCustomWorktreeVisibilitySourceIds(repo), [repo])

  useLayoutEffect(() => {
    currentMutationScopeRef.current = mutationScope
  }, [mutationScope])

  const { refreshTargetRepo, updateTargetRepo } = useWorktreeVisibilityHostActions(
    fetchWorktrees,
    updateRepo,
    requestedHostId
  )

  useVisibilityMutationFence({
    scope: mutationScope,
    repoId,
    currentScopeRef: currentMutationScopeRef,
    refresh: refreshTargetRepo,
    setActionState,
    setBusyPath,
    setIsToggling,
    setListState
  })

  // Require authoritative recovery scans; stale empty snapshots can hide worktrees that still exist on disk.
  useEffect(() => {
    if (!isOpen || !repoId) {
      return
    }
    // Reopening mid-write must not start scans that absorb mutation confirmation refreshes.
    if (getActiveVisibilityMutation(mutationScope)) {
      return
    }
    let cancelled = false
    setListState('checking')
    void refreshTargetRepo(repoId, { requireAuthoritative: true }).then((refreshed) => {
      if (!cancelled) {
        setListState(refreshed ? 'ready' : 'failed')
      }
    })
    return () => {
      cancelled = true
    }
  }, [isOpen, mutationScope, refreshTargetRepo, repoId])

  const handleRetryList = useCallback(async () => {
    if (!repoId) {
      return
    }
    setListState('checking')
    const refreshed = await refreshTargetRepo(repoId, { requireAuthoritative: true })
    if (currentMutationScopeRef.current === mutationScope) {
      setListState(refreshed ? 'ready' : 'failed')
    }
  }, [mutationScope, refreshTargetRepo, repoId])

  const handleShowWorktree = useCallback(
    async (worktreePath: string) => {
      if (!repo) {
        return
      }
      const mutation: ActiveVisibilityMutation = { kind: 'row', path: worktreePath }
      const targetMutationScope = getRepoHostIdentity(repo)
      startVisibilityMutation(targetMutationScope, mutation)
      setBusyPath(worktreePath)
      try {
        await importNewExternalWorktreeInboxPaths({
          projectId: repo.id,
          repo,
          worktreePaths: [worktreePath],
          updateRepo: updateTargetRepo,
          fetchWorktrees: refreshTargetRepo,
          setInboxState: (_projectId, state) => {
            if (currentMutationScopeRef.current !== targetMutationScope) {
              return
            }
            setActionState(state)
            // Null action state proves an authoritative refetch succeeded, superseding the earlier failed scan.
            if (state === null) {
              setListState('ready')
            }
          }
        })
      } finally {
        finishVisibilityMutation(targetMutationScope, mutation)
        if (currentMutationScopeRef.current === targetMutationScope) {
          setBusyPath(null)
        }
      }
    },
    [refreshTargetRepo, repo, updateTargetRepo]
  )

  const commitSourceUpdate = useCallback(
    async (
      updates: Parameters<typeof updateTargetRepo>[1],
      isAccepted: (latestRepo: Repo) => boolean
    ): Promise<boolean> => {
      if (!repoId) {
        return false
      }
      const mutation: ActiveVisibilityMutation = { kind: 'toggle' }
      startVisibilityMutation(mutationScope, mutation)
      setActionState(null)
      setIsToggling(true)
      try {
        const updated = await updateTargetRepo(repoId, updates)
        const latestRepo = getLatestRepoForVisibilityScope(mutationScope)
        if (!updated || !latestRepo || !isAccepted(latestRepo)) {
          if (currentMutationScopeRef.current === mutationScope) {
            setActionState({
              pending: false,
              error: worktreeVisibilityUpdateError(
                updated,
                latestRepo?.worktreeVisibilitySourcePreferences,
                updates.worktreeVisibilitySourcePreferences
              )
            })
          }
          return false
        }
        const refreshed = await refreshTargetRepo(repoId, { requireAuthoritative: true })
        if (currentMutationScopeRef.current === mutationScope) {
          setListState(refreshed ? 'ready' : 'failed')
        }
        return true
      } finally {
        finishVisibilityMutation(mutationScope, mutation)
        if (currentMutationScopeRef.current === mutationScope) {
          setIsToggling(false)
        }
      }
    },
    [mutationScope, refreshTargetRepo, repoId, updateTargetRepo]
  )

  const handleUseDefault = useCallback(
    async (source: WorktreeVisibilitySourceRow) => {
      if (!repo) {
        return
      }
      const mutation = createWorktreeVisibilityUseGlobalMutation(repo, source, visibilityDefaults)
      await commitSourceUpdate(mutation.updates, mutation.isAccepted)
    },
    [commitSourceUpdate, repo, visibilityDefaults]
  )

  const handleSourceToggle = useCallback(
    async (source: WorktreeVisibilitySourceRow, checked: boolean) => {
      if (!repo) {
        return
      }
      const visibility = checked ? 'show' : 'hide'
      if (
        shouldUseGlobalWorktreeVisibility(
          repo,
          source,
          visibility,
          visibilityDefaults,
          removableSourceIds
        )
      ) {
        await handleUseDefault(source)
        return
      }
      const mutation = createWorktreeVisibilitySourceMutation(
        repo,
        source,
        visibility,
        visibilityDefaults
      )
      await commitSourceUpdate(mutation.updates, mutation.isAccepted)
    },
    [commitSourceUpdate, handleUseDefault, removableSourceIds, repo, visibilityDefaults]
  )

  const handleAddSource = useCallback(
    async (rootPath: string): Promise<WorktreeVisibilitySourceAddResult> => {
      if (!repo) {
        return 'save-failed'
      }
      const existing = normalizeCustomWorktreeVisibilitySources(
        repo.customWorktreeVisibilitySources
      )
      if ((existing?.length ?? 0) >= MAX_CUSTOM_WORKTREE_VISIBILITY_SOURCES) {
        return 'limit'
      }
      const id = createBrowserUuid().replaceAll('-', '')
      const candidate = normalizeCustomWorktreeVisibilitySources([{ id, rootPath }])?.[0]
      if (!candidate) {
        return 'invalid-path'
      }
      if (isDuplicateWorktreeVisibilitySource(repo, visibilityDefaults, candidate)) {
        return 'duplicate-path'
      }
      const next = normalizeCustomWorktreeVisibilitySources([...(existing ?? []), candidate])
      if (!next || next.length !== (existing?.length ?? 0) + 1) {
        return 'duplicate-path'
      }
      const saved = await commitSourceUpdate(
        {
          customWorktreeVisibilitySources: next,
          worktreeVisibilitySourcePreferences: buildWorktreeSourcePreferenceUpdate(
            repo,
            { kind: 'custom', id },
            'hide'
          )
        },
        (latestRepo) =>
          normalizeCustomWorktreeVisibilitySources(
            latestRepo.customWorktreeVisibilitySources
          )?.some((source) => source.id === id) === true &&
          effectiveCustomWorktreeSourceVisibility(latestRepo, id, visibilityDefaults) === 'hide'
      )
      return saved ? 'added' : 'save-failed'
    },
    [commitSourceUpdate, repo, visibilityDefaults]
  )

  const handleRemoveSource = useCallback(
    async (source: CustomWorktreeVisibilitySource) => {
      if (!repo) {
        return
      }
      const next = (
        normalizeCustomWorktreeVisibilitySources(repo.customWorktreeVisibilitySources) ?? []
      ).filter((candidate) => candidate.id !== source.id)
      await commitSourceUpdate(
        {
          customWorktreeVisibilitySources: next,
          worktreeVisibilitySourcePreferences: removeCustomWorktreeSourcePreference(repo, source.id)
        },
        (latestRepo) =>
          !normalizeCustomWorktreeVisibilitySources(
            latestRepo.customWorktreeVisibilitySources
          )?.some((candidate) => candidate.id === source.id) &&
          normalizeWorktreeVisibilitySourcePreferences(
            latestRepo.worktreeVisibilitySourcePreferences
          )?.custom?.[source.id] === undefined
      )
    },
    [commitSourceUpdate, repo]
  )

  if (!isOpen || !repo || !isGitRepoKind(repo)) {
    return null
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          setHasAddSourceDraft(false)
          closeModal()
        }
      }}
    >
      <DialogContent
        surface="opaque-panel"
        // Bounded so a long list scrolls inside its own region instead of growing the dialog.
        className="flex max-h-[64vh] flex-col sm:max-w-[520px]"
        data-unsaved-draft={hasAddSourceDraft || undefined}
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasAddSourceDraft)}
        onEscapeKeyDown={(event) => {
          // Esc in the folder field cancels the field, not the dialog; a held key must not close the dialog after it returns.
          if (
            event.repeat ||
            (event.target instanceof Element && event.target.closest('[data-add-source-form]'))
          ) {
            event.preventDefault()
          }
        }}
      >
        <WorktreeVisibilityDialogBody
          repo={repo}
          detected={detected}
          visibilityDefaults={visibilityDefaults}
          removableSourceIds={removableSourceIds}
          listState={listState}
          busyPath={effectiveBusyPath}
          busy={effectiveBusyPath !== null || effectivelyToggling || listState === 'checking'}
          actionError={actionState?.error ?? undefined}
          onShow={(path) => void handleShowWorktree(path)}
          onToggle={(source, enabled) => void handleSourceToggle(source, enabled)}
          onUseGlobal={(source) => void handleUseDefault(source)}
          onAdd={handleAddSource}
          onRemove={(source) => void handleRemoveSource(source)}
          onRetry={() => void handleRetryList()}
          onAddSourceDraftChange={setHasAddSourceDraft}
        />
      </DialogContent>
    </Dialog>
  )
}
