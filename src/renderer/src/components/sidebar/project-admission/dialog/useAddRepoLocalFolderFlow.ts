import { useCallback, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import {
  buildNestedRepoScanTelemetry,
  createNestedRepoTelemetryAttemptId
} from '#shared/telemetry/nested-repo-telemetry'
import type { AddRepoExistingWorkspaceSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { Repo } from '#shared/repository/repo-types'
import type { FolderConfirmation } from '../host-selection/use-add-repo-hosted-controller'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import type { ShowNestedRepoReviewArgs } from '../nested-import/useAddRepoNestedReviewState'
import { createNestedRepoScanId } from './add-repo-dialog-types'
import { confirmNonGitFolderAdd } from './non-git-folder-confirmation'
import { translate } from '@/i18n/i18n'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { worktreeRefreshOptions } from '../host-selection/add-repo-runtime-owner'
import type { CompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import { addRepoBusyLabels } from './add-repo-busy-labels'
import {
  addLocalPathsForGeneration,
  heldByWslHostOffer,
  useDroppedLocalPathAutoAdd,
  usePickedLocalPathsAutoAdd,
  type LocalPathAddMode,
  type LocalPathAddResult,
  type PausedLocalPathAdd,
  type OfferWslHost
} from './add-repo-local-path-batch'
import { runWithFinally } from '@/lib/run-with-finally'

export function useAddRepoLocalFolderFlow({
  isOpen,
  droppedLocalPath,
  pickedLocalPaths = null,
  onPickedPathsUnsettled,
  onHeldPathUnsettled,
  activeRuntimeEnvironmentId,
  folderConfirmation,
  onFolderReady,
  openModal,
  closeModal,
  setActiveNestedScanId,
  setNestedScanInProgress,
  showNestedRepoReview,
  onGitRepoReady,
  setIsAdding,
  setAddProjectBusyLabel,
  offerWslHost
}: {
  isOpen: boolean
  droppedLocalPath: string
  pickedLocalPaths?: readonly string[] | null
  /** Close a suppressed start dialog when pre-picked paths finish without opening nested review or another modal. */
  onPickedPathsUnsettled?: () => void
  /** The same for a pre-picked path added later, from the notice that held it. */
  onHeldPathUnsettled?: () => void
  activeRuntimeEnvironmentId: string | null | undefined
  folderConfirmation: FolderConfirmation
  onFolderReady?: (repo: Repo) => void
  openModal: AppState['openModal']
  closeModal: () => void
  setActiveNestedScanId: (scanId: string | null, runtimeEnvironmentId?: string | null) => void
  setNestedScanInProgress: (inProgress: boolean) => void
  showNestedRepoReview: (args: ShowNestedRepoReviewArgs) => void
  onGitRepoReady: CompleteGitRepoAdd
  setIsAdding: (isAdding: boolean) => void
  setAddProjectBusyLabel: (label: string | null) => void
  /** True when it held this single local path to offer running its WSL distro as a host. */
  offerWslHost?: OfferWslHost
}): {
  handleBrowse: () => Promise<void>
  resetLocalFolderFlow: (hostChosen?: boolean) => void
  handleAddLocalPath: (path: string, source: AddRepoExistingWorkspaceSource) => Promise<unknown>
} {
  const localAddGenRef = useRef(0)
  const droppedLocalPathHandledRef = useRef<string | null>(null)
  const pickedLocalPathsHandledRef = useRef<readonly string[] | null>(null)
  const scanningPathRef = useRef<string | null>(null)

  // Handled paths stay handled until close: a host change must not add them here again.
  const resetLocalFolderFlow = useCallback((hostChosen = false): void => {
    localAddGenRef.current++
    const scanningPath = scanningPathRef.current
    scanningPathRef.current = null
    if (hostChosen && scanningPath) {
      toast.info(
        translate(
          'auto.components.sidebar.useAddRepoLocalFolderFlow.stoppedByHostChange',
          '“{{folder}}” wasn’t added because you chose another host.',
          { folder: getRuntimePathBasename(scanningPath) || scanningPath }
        )
      )
    }
  }, [])

  useLayoutEffect(
    () => () => {
      resetLocalFolderFlow()
      droppedLocalPathHandledRef.current = null
      pickedLocalPathsHandledRef.current = null
    },
    [resetLocalFolderFlow]
  )

  const clearNestedScanState = useCallback((): void => {
    setNestedScanInProgress(false)
    setActiveNestedScanId(null)
  }, [setActiveNestedScanId, setNestedScanInProgress])

  const finishAddAttempt = useCallback(
    (gen?: number): void => {
      if (gen === undefined || gen === localAddGenRef.current) {
        clearNestedScanState()
        setIsAdding(false)
        setAddProjectBusyLabel(null)
      }
    },
    [clearNestedScanState, setAddProjectBusyLabel, setIsAdding]
  )

  const addLocalPathForGeneration = useCallback(
    async (
      path: string,
      source: AddRepoExistingWorkspaceSource,
      gen: number,
      mode: LocalPathAddMode = 'single'
    ): Promise<LocalPathAddResult> => {
      if (activeRuntimeEnvironmentId?.trim()) {
        toast.error(
          translate(
            'auto.components.sidebar.useAddRepoLocalFolderFlow.7ab10e4974',
            'Use a host path to add projects from a remote host.'
          )
        )
        closeModal()
        return { status: 'paused' }
      }
      setAddProjectBusyLabel(addRepoBusyLabels.scanningRepositories())
      return runWithFinally(
        async () => {
          const attemptId = createNestedRepoTelemetryAttemptId()
          const scanId = createNestedRepoScanId()
          const showReview = (
            extra: Pick<ShowNestedRepoReviewArgs, 'scan' | 'inProgress' | 'reportProject'>
          ): void =>
            showNestedRepoReview({
              ...extra,
              selectedPath: path,
              connectionId: null,
              attemptId,
              runtimeKind: 'local',
              scanId,
              runtimeEnvironmentId: activeRuntimeEnvironmentId
            })
          setActiveNestedScanId(scanId, activeRuntimeEnvironmentId ?? null)
          setNestedScanInProgress(true)
          scanningPathRef.current = path
          const scan = await appStoreActions.scanNestedRepos(path, undefined, {
            scanId,
            runtimeEnvironmentId: activeRuntimeEnvironmentId ?? null,
            onProgress:
              mode === 'batch'
                ? undefined
                : (progressScan) => {
                    if (
                      gen !== localAddGenRef.current ||
                      progressScan.selectedPathKind !== 'non_git_folder' ||
                      progressScan.repos.length === 0
                    ) {
                      return
                    }
                    showReview({ scan: progressScan, inProgress: true })
                  }
          })
          if (gen !== localAddGenRef.current) {
            return { status: 'cancelled' }
          }
          scanningPathRef.current = null
          clearNestedScanState()
          track(
            'add_repo_nested_scan_result',
            buildNestedRepoScanTelemetry({
              attemptId,
              surface: 'sidebar',
              runtimeKind: 'local',
              scan
            })
          )
          if (scan?.selectedPathKind === 'non_git_folder' && mode === 'batch') {
            return { status: 'skipped' }
          }
          if (scan?.selectedPathKind === 'non_git_folder' && scan.repos.length > 0) {
            // Why: a single-folder decision point cannot queue competing batch review states.
            // Review actions stay disabled until this final show, so it is the one that reports.
            const projectAdded = new Promise<PausedLocalPathAdd | null>((reportProject) =>
              showReview({ scan, inProgress: false, reportProject })
            )
            return { status: 'paused', projectAdded }
          }
          if (scan?.selectedPathKind === 'non_git_folder') {
            closeModal()
            const folder = confirmNonGitFolderAdd(openModal, path)
            return {
              status: 'paused',
              projectAdded: folder.then((repo) => (repo ? { repo } : null))
            }
          }
          setAddProjectBusyLabel(addRepoBusyLabels.openingProject())
          const confirmFolder = folderConfirmation(() => gen === localAddGenRef.current)
          let asksToOpenFolder = false
          const repo = await appStoreActions.addRepoPath(path, undefined, {
            runtimeEnvironmentId: activeRuntimeEnvironmentId ?? null,
            onNonGitFolder: (folder) => {
              asksToOpenFolder = true
              if (confirmFolder) {
                confirmFolder(folder)
              } else {
                openModal('confirm-non-git-folder', folder)
              }
            }
          })
          if (gen !== localAddGenRef.current) {
            return { status: 'cancelled' }
          }
          if (!repo) {
            return { status: 'failed', asksToOpenFolder }
          }
          if (isGitRepoKind(repo)) {
            // Why: a transient non-authoritative refresh must not strand a persisted repo.
            const ownerOptions = worktreeRefreshOptions(activeRuntimeEnvironmentId ?? null)
            await appStoreActions.fetchWorktrees(repo.id, ownerOptions)
            if (gen !== localAddGenRef.current) {
              return { status: 'cancelled' }
            }
            if (mode === 'single') {
              await onGitRepoReady(repo.id, source, ownerOptions.executionHostId)
            }
          } else if (!onFolderReady) {
            closeModal()
          } else if (mode === 'single') {
            onFolderReady(repo)
          }
          return { status: 'completed', repo }
        },
        () => {
          if (gen === localAddGenRef.current) {
            scanningPathRef.current = null
            clearNestedScanState()
          }
        }
      )
    },
    [
      activeRuntimeEnvironmentId,
      clearNestedScanState,
      closeModal,
      onGitRepoReady,
      onFolderReady,
      folderConfirmation,
      openModal,
      setActiveNestedScanId,
      setAddProjectBusyLabel,
      setNestedScanInProgress,
      showNestedRepoReview
    ]
  )

  const handleAddLocalPath = useCallback(
    async (
      path: string,
      source: AddRepoExistingWorkspaceSource,
      mode: LocalPathAddMode = 'single'
    ): Promise<LocalPathAddResult> => {
      const gen = ++localAddGenRef.current
      let unsettled = true
      setIsAdding(true)
      return runWithFinally(
        async () => {
          const result = await addLocalPathForGeneration(path, source, gen, mode)
          unsettled = result.status === 'failed'
          return result
        },
        () => {
          if (unsettled && gen === localAddGenRef.current) {
            onHeldPathUnsettled?.()
          }
          finishAddAttempt(gen)
        }
      )
    },
    [addLocalPathForGeneration, finishAddAttempt, onHeldPathUnsettled, setIsAdding]
  )

  const handleAddLocalPaths = useCallback(
    (paths: readonly string[], source: AddRepoExistingWorkspaceSource, gen: number) =>
      addLocalPathsForGeneration({
        paths,
        source,
        gen,
        isCurrentGen: () => gen === localAddGenRef.current,
        activeRuntimeEnvironmentId,
        addLocalPathForGeneration,
        onFolderReady,
        onGitRepoReady
      }),
    [activeRuntimeEnvironmentId, addLocalPathForGeneration, onFolderReady, onGitRepoReady]
  )

  useDroppedLocalPathAutoAdd({
    isOpen,
    droppedLocalPath,
    droppedLocalPathHandledRef,
    localAddGenRef,
    offerWslHost,
    addPath: handleAddLocalPath
  })

  usePickedLocalPathsAutoAdd({
    isOpen,
    pickedLocalPaths,
    pickedLocalPathsHandledRef,
    localAddGenRef,
    offerWslHost,
    addPaths: handleAddLocalPaths,
    onUnsettled: onPickedPathsUnsettled,
    setIsAdding,
    onFinishAttempt: finishAddAttempt
  })

  const handleBrowse = useCallback(async (): Promise<void> => {
    const gen = ++localAddGenRef.current
    setIsAdding(true)
    setAddProjectBusyLabel(addRepoBusyLabels.chooseFolder())
    await runWithFinally(
      async () => {
        const paths = await window.api.repos.pickFolders()
        if (paths.length === 0 || gen !== localAddGenRef.current) {
          return
        }
        const isCurrent = (): boolean => gen === localAddGenRef.current
        if (
          paths.length === 1
            ? await heldByWslHostOffer(offerWslHost, paths[0], isCurrent)
            : !isCurrent()
        ) {
          return
        }
        await handleAddLocalPaths(paths, 'local_folder_picker', gen)
      },
      () => finishAddAttempt(gen)
    )
  }, [finishAddAttempt, handleAddLocalPaths, offerWslHost, setAddProjectBusyLabel, setIsAdding])

  return { handleBrowse, resetLocalFolderFlow, handleAddLocalPath }
}
