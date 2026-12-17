import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteRepo } from './AddRepoSteps'
import { useCreateRepo } from '../create/useCreateRepo'
import { useAddRepoCloneFlow } from './useAddRepoCloneFlow'
import { useAddRepoLocalFolderFlow } from './useAddRepoLocalFolderFlow'
import { useAddRepoServerPathFlow } from './useAddRepoServerPathFlow'
import { useAddRepoHostSelection } from '../host-selection/use-add-repo-host-selection'
import { useCompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import { useCreateProjectDefaults } from '../create/useCreateProjectDefaults'
import { useAddRepoHostScopedReset } from '../host-selection/use-add-repo-host-scoped-reset'
import { useAddRepoNestedReviewController } from '../nested-import/useAddRepoNestedReviewController'
import {
  useAddRepoHostedController,
  type AddRepoDialogProps
} from '../host-selection/use-add-repo-hosted-controller'
import { useAddRepoWslHostPaths } from '../host-selection/use-add-repo-wsl-host-paths'
import { useAddRepoDialogModalPaths } from './use-add-repo-dialog-modal-paths'
import { useAddRepoEntryStepState, useApplyEntryRequest } from './use-add-repo-entry-request-state'
import { useAddRepoWindowsDriveRefusal } from '../host-selection/use-add-repo-windows-drive-refusal'
import { useAddRepoWslHostOffer } from '../host-selection/use-add-repo-wsl-host-offer'
import { appStoreActions } from '@/store/actions'

export function useAddRepoDialogFlows({ hosted }: AddRepoDialogProps) {
  const isOpen = useAppStoreKey('activeModal', (activeModal) =>
    hosted ? hosted.open : activeModal === 'add-repo'
  )
  const modalPaths = useAddRepoDialogModalPaths(Boolean(hosted), hosted?.entryRequest)
  const addRepoPath = appStoreActions.addRepoPath
  const addNonGitFolder = appStoreActions.addNonGitFolder
  const openModal = appStoreActions.openModal
  const scanNestedRepos = appStoreActions.scanNestedRepos
  const cancelNestedRepoScan = appStoreActions.cancelNestedRepoScan
  const importNestedRepos = appStoreActions.importNestedRepos
  const repos = useAppStoreKey('repos')
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const settings = useAppStoreKey('settings')
  const { closeModal, closeForFolderHandoff, finishProjectAdd } = useAddRepoHostedController(hosted)
  const [step, setStep] = useAddRepoEntryStepState(isOpen, modalPaths.entryRequest)
  const [isAdding, setIsAdding] = useState(false)
  const [addProjectBusyLabel, setAddProjectBusyLabel] = useState<string | null>(null)
  const completeGitRepoAdd = useCompleteGitRepoAdd({
    closeModal,
    finishProjectAdd
  })
  const hostSelection = useAddRepoHostSelection({
    isOpen,
    setStep,
    preferredHostId: modalPaths.preferredHostId,
    defaultHostId: hosted?.defaultHostId ?? null,
    openKey: modalPaths.entryRequest?.id ?? null
  })
  const selectedRuntimeEnvironmentId =
    hostSelection.selectedParsedHost?.kind === 'runtime'
      ? hostSelection.selectedParsedHost.environmentId
      : null
  const nested = useAddRepoNestedReviewController({
    reviewRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    cancelNestedRepoScan,
    closeModal: closeForFolderHandoff,
    fetchWorktrees,
    importNestedRepos,
    onGitRepoReady: completeGitRepoAdd,
    setIsAdding,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    setStep
  })
  const remote = useRemoteRepo(
    fetchWorktrees,
    setStep,
    // Only the non-git confirmation handoff closes this remote flow.
    closeForFolderHandoff,
    (repoId, executionHostId) => completeGitRepoAdd(repoId, 'ssh_remote_path', executionHostId),
    selectedRuntimeEnvironmentId
  )
  const createRepo = useCreateRepo(
    fetchWorktrees,
    closeForFolderHandoff,
    (repoId, executionHostId) => completeGitRepoAdd(repoId, 'create_project', executionHostId),
    {
      hostId: hostSelection.selectedHostId,
      runtimeEnvironmentId: selectedRuntimeEnvironmentId,
      onWindowsDriveRefusal: (refusal, kind) => windowsDrive.showRefusal(refusal, 'create', kind)
    }
  )

  const createDefaults = useCreateProjectDefaults({
    step,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    createParent: createRepo.createParent,
    setCreateParent: createRepo.setCreateParent
  })
  const createKind: 'git' | 'folder' =
    createRepo.createKindChoice ??
    (createDefaults.createGitAvailability === 'unavailable' ? 'folder' : 'git')

  const clone = useAddRepoCloneFlow({
    step,
    hostId: hostSelection.selectedHostId,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    workspaceDir: settings?.workspaceDir,
    fetchWorktrees,
    onGitRepoReady: completeGitRepoAdd
  })

  const wslHostOffer = useAddRepoWslHostOffer(isOpen, hostSelection, modalPaths.droppedHostPath)
  const { handleBrowse, resetLocalFolderFlow, handleAddLocalPath } = useAddRepoLocalFolderFlow({
    isOpen,
    droppedLocalPath: modalPaths.droppedLocalPath,
    pickedLocalPaths: modalPaths.pickedLocalPaths,
    onPickedPathsUnsettled: closeModal,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    addRepoPath,
    openModal,
    closeModal: closeForFolderHandoff,
    fetchWorktrees,
    scanNestedRepos,
    setActiveNestedScanId: nested.setActiveNestedScanId,
    setNestedScanInProgress: nested.setNestedScanInProgress,
    showNestedRepoReview: nested.showNestedRepoReview,
    onGitRepoReady: completeGitRepoAdd,
    setIsAdding,
    setAddProjectBusyLabel,
    offerWslHost: wslHostOffer.offer
  })
  const server = useAddRepoServerPathFlow({
    addRepoPath,
    addNonGitFolder,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    closeModal: closeForFolderHandoff,
    fetchWorktrees,
    getNestedRepoRuntimeKind: nested.getNestedRepoRuntimeKind,
    scanNestedRepos,
    setActiveNestedScanId: nested.setActiveNestedScanId,
    setNestedScanInProgress: nested.setNestedScanInProgress,
    showNestedRepoReview: nested.showNestedRepoReview,
    onGitRepoReady: completeGitRepoAdd,
    setAddProjectBusyLabel,
    onWindowsDriveRefusal: (refusal) => windowsDrive.showRefusal(refusal)
  })

  const resetState = useAddRepoHostScopedReset({
    isOpen,
    hostSelection,
    setStep,
    setIsAdding,
    setAddProjectBusyLabel,
    resetLocalFolderFlow,
    resetServerPathFlow: server.resetServerPathFlow,
    resetCloneFlow: clone.resetCloneFlow,
    resetCreateDefaultState: createDefaults.resetCreateDefaultState,
    resetCreateState: createRepo.resetCreateState,
    resetRemoteState: remote.resetRemoteState,
    resetNestedImportFlow: nested.resetNestedImportFlow,
    resetNestedRepoReviewState: nested.resetNestedRepoReviewState
  })

  const windowsDrive = useAddRepoWindowsDriveRefusal({
    isOpen,
    selectedHostId: hostSelection.selectedHostId,
    selectHost: hostSelection.handleSelectAddProjectHost,
    addLocalPath: handleAddLocalPath,
    createStep: {
      setStep,
      setCreateParent: createRepo.setCreateParent,
      setCreateKind: createRepo.setCreateKind
    },
    closeForFolderHandoff
  })
  useApplyEntryRequest({
    isOpen,
    entryRequest: modalPaths.entryRequest,
    selectedHostId: hostSelection.selectedHostId,
    showRefusal: windowsDrive.showRefusal,
    setCloneUrl: clone.changeCloneUrl
  })
  // Apply dropped paths after host reset so the switch cannot erase them.
  const { browseWslHost, prefilledServerPath, clearPrefilledServerPath } = useAddRepoWslHostPaths({
    isOpen,
    droppedHostPath: wslHostOffer.hostPath,
    selectedHostId: hostSelection.selectedHostId,
    setServerPath: server.setServerPath,
    setStep,
    onWindowsDriveRefusal: windowsDrive.showRefusal
  })

  return {
    isOpen,
    step,
    setStep,
    modalPaths,
    isAdding,
    addProjectBusyLabel,
    closeModal,
    hostSelection,
    selectedRuntimeEnvironmentId,
    repos,
    createRepo,
    createKind,
    wslHostOffer,
    handleBrowse,
    handleAddLocalPath,
    resetState,
    windowsDrive,
    browseWslHost,
    prefilledServerPath,
    clearPrefilledServerPath,
    nested,
    remote,
    createDefaults,
    clone,
    server
  }
}
