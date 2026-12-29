import React, { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteRepo } from './AddRepoSteps'
import { useCreateRepo } from '../create/useCreateRepo'
import { AddRepoDialogStepContent } from './AddRepoDialogStepContent'
import { useAddRepoCloneFlow } from './useAddRepoCloneFlow'
import { useAddRepoLocalFolderFlow } from './useAddRepoLocalFolderFlow'
import { useAddRepoServerPathFlow } from './useAddRepoServerPathFlow'
import { useAddRepoHostSelection } from '../host-selection/use-add-repo-host-selection'
import { useCompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import { useCreateProjectDefaults } from '../create/useCreateProjectDefaults'
import { useAddRepoHostScopedReset } from '../host-selection/use-add-repo-host-scoped-reset'
import { AddRepoDialogChrome } from './AddRepoDialogChrome'
import { AddRepoHostSelectorSlot } from '../host-selection/AddRepoHostSelectorSlot'
import { useAddRepoNestedReviewController } from '../nested-import/useAddRepoNestedReviewController'
import {
  useAddRepoHostedController,
  type AddRepoDialogProps
} from '../host-selection/use-add-repo-hosted-controller'
import { routeAddRepoBrowse } from './add-repo-browse-authority'
import { useAddRepoWslHostPaths } from '../host-selection/use-add-repo-wsl-host-paths'
import { useAddRepoDialogModalPaths } from './use-add-repo-dialog-modal-paths'
import { useAddRepoEntryStepState, useApplyEntryRequest } from './use-add-repo-entry-request-state'
import { useAddRepoWindowsDriveRefusal } from '../host-selection/use-add-repo-windows-drive-refusal'
import { useAddRepoWslHostOffer } from '../host-selection/use-add-repo-wsl-host-offer'
import { useManageHostsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { usePickedFolderHostSelection } from '../host-selection/use-picked-folder-host-selection'
import { appStoreActions } from '@/store/actions'
import { getCloneDestinationAutoFill } from '../create/clone-defaults'

// oxlint-disable-next-line complexity -- entry modes share one outside-dismiss draft guard
export default React.memo(function AddRepoDialog({ hosted }: AddRepoDialogProps) {
  const isOpen = useAppStoreKey('activeModal', (activeModal) =>
    hosted ? hosted.open : activeModal === 'add-repo'
  )
  const modalPaths = useAddRepoDialogModalPaths(Boolean(hosted), hosted?.entryRequest)
  const { scanNestedRepos, cancelNestedRepoScan, importNestedRepos, fetchWorktrees } =
    appStoreActions
  const repoCount = useAppStoreKey('repos', (repos) => repos.length)
  const settings = useAppStoreKey('settings')
  const [step, setStep] = useAddRepoEntryStepState(isOpen, modalPaths.entryRequest)
  const [isAdding, setIsAdding] = useState(false)
  const [addProjectBusyLabel, setAddProjectBusyLabel] = useState<string | null>(null)
  const hostSelection = useAddRepoHostSelection({
    isOpen,
    setStep,
    preferredHostId: modalPaths.preferredHostId,
    defaultHostId: hosted?.defaultHostId ?? null,
    openKey: modalPaths.entryRequest?.id ?? null
  })
  const admission = useAddRepoHostedController(hosted, hostSelection.selectedHostId, step)
  const { closeModal, closeForFolderHandoff, folderHandoff } = admission
  const completeGitRepoAdd = useCompleteGitRepoAdd(admission)
  const selectedRuntimeEnvironmentId =
    hostSelection.selectedParsedHost?.kind === 'runtime'
      ? hostSelection.selectedParsedHost.environmentId
      : null
  const {
    nestedScan,
    nestedConnectionId,
    nestedSelectedPaths,
    nestedGroupName,
    nestedScanInProgress,
    nestedScanId,
    setNestedSelectedPaths,
    setNestedGroupName,
    setNestedScanInProgress,
    getNestedRepoRuntimeKind,
    showNestedRepoReview,
    setActiveNestedScanId,
    handleStopNestedScan,
    resetNestedRepoReviewState,
    handleImportNestedRepos,
    handleOpenNestedRootFolder,
    resetNestedImportFlow,
    trackNestedBackAction
  } = useAddRepoNestedReviewController({
    folderHandoff,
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
  const {
    sshTargets,
    selectedTargetId,
    remotePath,
    remoteError,
    isAddingRemote,
    selectRemoteTarget,
    setRemotePath,
    setRemoteError,
    resetRemoteState,
    handleOpenRemoteStep,
    handleAddRemoteRepo,
    handleConnectTarget
  } = useRemoteRepo(
    fetchWorktrees,
    setStep,
    // Only the non-git confirmation handoff closes this remote flow.
    closeForFolderHandoff,
    (repoId, executionHostId) => completeGitRepoAdd(repoId, 'ssh_remote_path', executionHostId),
    selectedRuntimeEnvironmentId,
    folderHandoff
  )
  const createRepo = useCreateRepo(
    fetchWorktrees,
    closeForFolderHandoff,
    (repoId, executionHostId) => completeGitRepoAdd(repoId, 'create_project', executionHostId),
    {
      folderHandoff,
      hostId: hostSelection.selectedHostId,
      runtimeEnvironmentId: selectedRuntimeEnvironmentId,
      onWindowsDriveRefusal: (refusal, kind) => windowsDrive.showRefusal(refusal, 'create', kind)
    }
  )

  const {
    createDefaultParent,
    createGitAvailability,
    createRuntimeParentStatus,
    createParentDefaultPending,
    resetCreateDefaultState,
    markCreateParentTouched
  } = useCreateProjectDefaults({
    step,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    createParent: createRepo.createParent,
    setCreateParent: createRepo.setCreateParent
  })
  const createKind: 'git' | 'folder' =
    createRepo.createKindChoice ?? (createGitAvailability === 'unavailable' ? 'folder' : 'git')

  const {
    cloneUrl,
    cloneDestination,
    cloneError,
    cloneFolder,
    cloneProgress,
    isCloning,
    changeCloneUrl,
    changeCloneDestination,
    changeCloneFolderName,
    setCloneError,
    resetCloneFlow,
    abortLocalClone,
    handlePickDestination,
    handleClone
  } = useAddRepoCloneFlow({
    step,
    hostId: hostSelection.selectedHostId,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    workspaceDir: settings?.workspaceDir,
    fetchWorktrees,
    onGitRepoReady: completeGitRepoAdd
  })

  const suppressStartStep = modalPaths.entryRequest?.kind === 'picked-local-paths'
  const selectorHostSelection = usePickedFolderHostSelection(
    hostSelection,
    hosted ? modalPaths.entryRequest : null,
    closeModal
  )
  const wslHostOffer = useAddRepoWslHostOffer(isOpen, hostSelection, modalPaths.droppedHostPath)
  const { handleBrowse, resetLocalFolderFlow, handleAddLocalPath } = useAddRepoLocalFolderFlow({
    isOpen,
    droppedLocalPath: modalPaths.droppedLocalPath,
    pickedLocalPaths: modalPaths.pickedLocalPaths,
    onPickedPathsUnsettled: closeModal,
    onHeldPathUnsettled: hosted && suppressStartStep ? closeModal : undefined,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    folderConfirmation: admission.folderConfirmation,
    onFolderReady: folderHandoff ? closeForFolderHandoff : undefined,
    openModal: admission.openModal,
    closeModal: closeForFolderHandoff,
    setActiveNestedScanId,
    setNestedScanInProgress,
    showNestedRepoReview,
    onGitRepoReady: completeGitRepoAdd,
    setIsAdding,
    setAddProjectBusyLabel,
    offerWslHost: wslHostOffer.offer
  })
  const {
    serverPath,
    isAddingServerPath,
    setServerPath,
    resetServerPathFlow,
    handleAddServerPath
  } = useAddRepoServerPathFlow({
    addRepoPath: appStoreActions.addRepoPath,
    folderConfirmation: admission.folderConfirmation,
    addNonGitFolder: appStoreActions.addNonGitFolder,
    folderHandoff,
    activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
    closeModal: closeForFolderHandoff,
    fetchWorktrees,
    getNestedRepoRuntimeKind,
    scanNestedRepos,
    setActiveNestedScanId,
    setNestedScanInProgress,
    showNestedRepoReview,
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
    resetServerPathFlow,
    resetCloneFlow,
    abortLocalClone,
    resetCreateDefaultState,
    resetCreateState: createRepo.resetCreateState,
    resetRemoteState,
    resetNestedImportFlow,
    resetNestedRepoReviewState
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
    setCloneUrl: changeCloneUrl
  })
  // Apply dropped paths after host reset so the switch cannot erase them.
  const { browseWslHost, prefilledServerPath, clearPrefilledServerPath } = useAddRepoWslHostPaths({
    isOpen,
    droppedHostPath: wslHostOffer.hostPath,
    selectedHostId: hostSelection.selectedHostId,
    setServerPath,
    addServerPath: (path) => void handleAddServerPath('git', path),
    setStep,
    onWindowsDriveRefusal: windowsDrive.showRefusal
  })

  // Clone and create need a host; each clears its own stale error first.
  const openHostStep = (next: 'clone' | 'create', clearError: (error: null) => void) => () => {
    if (hostSelection.selectedHostId) {
      clearError(null)
      setStep(next)
    }
  }

  const handleBack = (): void => {
    if (step === 'nested') {
      trackNestedBackAction()
    }
    resetState()
  }

  const handleOpenChange = (open: boolean): void => {
    if (!open) {
      if (step === 'nested' && !isAdding) {
        trackNestedBackAction()
      }
      closeModal()
      resetState()
    }
  }

  const startStepNotice = windowsDrive.notice ?? wslHostOffer.notice(handleAddLocalPath)
  const directEntry = modalPaths.entryRequest !== null
  const chromeOpen = isOpen && (!suppressStartStep || step !== 'add' || startStepNotice !== null)

  const defaultCloneDestination =
    getCloneDestinationAutoFill({
      step,
      cloneDestination: '',
      activeRuntimeEnvironmentId: selectedRuntimeEnvironmentId,
      workspaceDir: settings?.workspaceDir,
      cloneStepAutoFilled: false
    })?.destination ?? ''
  // Keep all entry modes in one guard so outside clicks never discard a typed add-project draft.
  const hasUnsavedDraft =
    (Boolean(serverPath.trim()) && prefilledServerPath !== serverPath) ||
    Boolean(cloneUrl.trim()) ||
    (Boolean(cloneDestination.trim()) &&
      cloneDestination.trim() !== defaultCloneDestination.trim()) ||
    remotePath.trim() !== '~/' ||
    Boolean(createRepo.createName.trim()) ||
    (Boolean(createRepo.createParent.trim()) &&
      createRepo.createParent.trim() !== createDefaultParent.trim()) ||
    createRepo.createKindChoice !== null ||
    Boolean(nestedGroupName.trim()) ||
    nestedSelectedPaths.size > 0
  const serverBusy = isAddingServerPath || windowsDrive.busy
  const isBusy = isAdding || isCloning || serverBusy || isAddingRemote || createRepo.isCreating
  const openManageHosts = useManageHostsSettingsAction(hasUnsavedDraft, resetState)
  // Refused before the discard question, so an add in flight never asks and then stays.
  const handleManageHosts = (): void => {
    if (!isBusy) {
      openManageHosts()
    }
  }

  if (isOpen && !chromeOpen && hosted?.renderPending && addProjectBusyLabel) {
    return hosted.renderPending(addProjectBusyLabel)
  }

  return (
    <AddRepoDialogChrome
      isOpen={chromeOpen}
      step={step}
      hideBack={directEntry}
      hasUnsavedDraft={hasUnsavedDraft}
      isAdding={isAdding}
      isCloning={isCloning}
      onBack={handleBack}
      onCloseAutoFocus={hosted?.onCloseAutoFocus}
      onOpenChange={handleOpenChange}
    >
      <AddRepoDialogStepContent
        step={step}
        isRuntimeEnvironmentActive={Boolean(selectedRuntimeEnvironmentId)}
        activeRuntimeEnvironmentId={selectedRuntimeEnvironmentId}
        repoCount={repoCount}
        isAdding={isAdding}
        addProjectBusyLabel={addProjectBusyLabel}
        nestedScanInProgress={nestedScanInProgress}
        nestedScanId={nestedScanId}
        serverPath={serverPath}
        serverPathPrefilled={prefilledServerPath !== null && prefilledServerPath === serverPath}
        directEntry={directEntry}
        isAddingServerPath={serverBusy}
        cloneUrl={cloneUrl}
        cloneDestination={cloneDestination}
        cloneError={cloneError}
        cloneFolder={cloneFolder}
        cloneProgress={cloneProgress}
        isCloning={isCloning}
        sshTargets={sshTargets}
        selectedTargetId={selectedTargetId}
        selectedHostLabel={hostSelection.selectedHostLabel}
        remotePath={remotePath}
        remoteError={remoteError}
        isAddingRemote={isAddingRemote}
        nestedScan={nestedScan}
        nestedIsSsh={Boolean(nestedConnectionId)}
        nestedSelectedPaths={nestedSelectedPaths}
        nestedGroupName={nestedGroupName}
        createName={createRepo.createName}
        createParent={createRepo.createParent}
        createKind={createKind}
        createError={createRepo.createError}
        isCreating={createRepo.isCreating}
        hostSelector={
          <AddRepoHostSelectorSlot
            hostSelection={selectorHostSelection}
            onManageHosts={handleManageHosts}
          />
        }
        windowsDriveNotice={startStepNotice}
        actionsDisabled={!hostSelection.selectedHostId || windowsDrive.busy}
        browseHostKind={hostSelection.selectedParsedHost?.kind === 'local' ? 'local' : 'runtime'}
        createDefaultParent={createDefaultParent}
        createGitAvailability={createGitAvailability}
        createRuntimeParentStatus={createRuntimeParentStatus}
        createParentDefaultPending={createParentDefaultPending}
        manualCreateParentEntry={Boolean(selectedRuntimeEnvironmentId)}
        onBrowse={() =>
          routeAddRepoBrowse(hostSelection.selectedParsedHost, {
            browseLocal: () => void handleBrowse(),
            browseRuntime: () => {
              clearPrefilledServerPath()
              setStep('server-path')
            },
            browseWslHost
          })
        }
        onOpenCloneStep={openHostStep('clone', setCloneError)}
        onOpenCreateStep={openHostStep('create', createRepo.setCreateError)}
        onOpenRemoteStep={handleOpenRemoteStep}
        onStopNestedScan={handleStopNestedScan}
        onServerPathChange={setServerPath}
        onAddServerPath={(kind) => void handleAddServerPath(kind)}
        onSelectTarget={(id) => {
          if (id !== selectedTargetId) {
            admission.cancelPendingCompletion()
            selectRemoteTarget(id)
          }
        }}
        onRemotePathChange={(value) => {
          setRemotePath(value)
          setRemoteError(null)
        }}
        onAddRemoteRepo={handleAddRemoteRepo}
        onConnectTarget={handleConnectTarget}
        onCloneUrlChange={changeCloneUrl}
        onCloneDestinationChange={changeCloneDestination}
        onCloneFolderNameChange={changeCloneFolderName}
        onPickCloneDestination={handlePickDestination}
        onClone={handleClone}
        onNestedGroupNameChange={setNestedGroupName}
        onNestedSelectedPathsChange={setNestedSelectedPaths}
        onImportNestedRepos={(mode) => void handleImportNestedRepos(mode)}
        onOpenNestedRootFolder={() => void handleOpenNestedRootFolder()}
        onCreateNameChange={(value) => {
          createRepo.setCreateName(value)
          createRepo.setCreateError(null)
        }}
        onCreateParentChange={(value) => {
          markCreateParentTouched(value)
          createRepo.setCreateParent(value)
          createRepo.setCreateError(null)
        }}
        onCreateKindChange={createRepo.setCreateKind}
        onPickCreateParent={() => {
          void createRepo.handlePickParent().then((dir) => {
            if (dir) {
              markCreateParentTouched(dir)
            }
          })
        }}
        onCreate={() => void createRepo.handleCreate(createKind)}
      />
    </AddRepoDialogChrome>
  )
})
