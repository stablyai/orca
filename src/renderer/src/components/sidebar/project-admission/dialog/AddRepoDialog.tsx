import React, { useLayoutEffect } from 'react'
import type { AddRepoDialogProps } from '../host-selection/use-add-repo-hosted-controller'
import { AddRepoDialogStepContent } from './AddRepoDialogStepContent'
import { AddRepoDialogChrome } from './AddRepoDialogChrome'
import { AddRepoHostSelectorSlot } from '../host-selection/AddRepoHostSelectorSlot'
import { routeAddRepoBrowse } from './add-repo-browse-authority'
import { useManageHostsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useAddRepoDialogFlows } from './use-add-repo-dialog-flows'

export default React.memo(function AddRepoDialog({ hosted }: AddRepoDialogProps) {
  const {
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
  } = useAddRepoDialogFlows({ hosted })
  const {
    nestedScan,
    nestedConnectionId,
    nestedSelectedPaths,
    nestedGroupName,
    nestedScanInProgress,
    nestedScanId,
    setNestedSelectedPaths,
    setNestedGroupName,
    handleStopNestedScan,
    handleImportNestedRepos,
    handleOpenNestedRootFolder,
    trackNestedBackAction
  } = nested
  const {
    sshTargets,
    selectedTargetId,
    remotePath,
    remoteError,
    isAddingRemote,
    setSelectedTargetId,
    setRemotePath,
    setRemoteError,
    handleOpenRemoteStep,
    handleAddRemoteRepo,
    handleConnectTarget
  } = remote
  const {
    createDefaultParent,
    createGitAvailability,
    createRuntimeParentStatus,
    createParentDefaultPending,
    markCreateParentTouched
  } = createDefaults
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
    handlePickDestination,
    handleClone
  } = clone
  const { serverPath, isAddingServerPath, setServerPath, handleAddServerPath } = server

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
  const suppressStartStep = modalPaths.entryRequest?.kind === 'picked-local-paths'
  const chromeOpen = isOpen && (!suppressStartStep || step !== 'add' || startStepNotice !== null)

  const onDialogShown = hosted?.onDialogShown
  useLayoutEffect(() => {
    if (chromeOpen) {
      onDialogShown?.()
    }
  }, [chromeOpen, onDialogShown])

  const hasUnsavedManageHostsDraft =
    (Boolean(serverPath.trim()) && prefilledServerPath !== serverPath) ||
    Boolean(
      cloneUrl.trim() || remotePath.trim() || createRepo.createName.trim() || nestedGroupName.trim()
    ) ||
    nestedSelectedPaths.size > 0
  const isBusy =
    isAdding || isCloning || isAddingServerPath || isAddingRemote || createRepo.isCreating
  const openManageHosts = useManageHostsSettingsAction(hasUnsavedManageHostsDraft, resetState)
  // Refused before the discard question, so an add in flight never asks and then stays.
  const handleManageHosts = (): void => {
    if (!isBusy) {
      openManageHosts()
    }
  }

  return (
    <AddRepoDialogChrome
      isOpen={chromeOpen}
      step={step}
      hideBack={directEntry}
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
        repoCount={repos.length}
        isAdding={isAdding}
        addProjectBusyLabel={addProjectBusyLabel}
        nestedScanInProgress={nestedScanInProgress}
        nestedScanId={nestedScanId}
        serverPath={serverPath}
        serverPathPrefilled={prefilledServerPath !== null && prefilledServerPath === serverPath}
        directEntry={directEntry}
        isAddingServerPath={isAddingServerPath}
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
            hostSelection={hostSelection}
            onManageHosts={handleManageHosts}
          />
        }
        windowsDriveNotice={startStepNotice}
        actionsDisabled={!hostSelection.selectedHostId}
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
          setSelectedTargetId(id)
          setRemoteError(null)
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
