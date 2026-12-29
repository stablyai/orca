import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { resolveProjectCloneUrlPrefill } from '@/lib/workspace/creation/project-clone-url-prefill'
import { useWorkspaceCreationTour } from '@/components/contextual-tours/workspace-creation-tour-handoff'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '@/components/sidebar/host-admission/ssh/AddRemoteHostDialog'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type * as SetProjectLocationDialogModule from '@/components/new-workspace/project-location/SetProjectLocationDialog'
import { useTranslate } from '@/i18n/use-translate'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import type { SparsePresetDraftState } from '@/components/sparse/SparseCheckoutPresetSelect'
import type { SparsePresetDraft } from '@/components/sparse/SparseCheckoutPresetDraftForm'
import { NewWorkspaceComposerAdvancedSection } from './NewWorkspaceComposerAdvancedSection'
import { NewWorkspaceComposerAgentSection } from './NewWorkspaceComposerAgentSection'
import { focusStartPageField } from '@/lib/workspace/creation/start-page-field-focus'
import { NewWorkspaceComposerFooter } from './NewWorkspaceComposerFooter'
import { NewWorkspaceComposerNameSection } from './NewWorkspaceComposerNameSection'
import { ComposerMemberBaseBranchesSection } from '../branch-selection/ComposerMemberBaseBranchesSection'
import {
  ComposerRunTarget,
  NewWorkspaceComposerProjectSection
} from './NewWorkspaceComposerProjectSection'
import {
  EMPTY_EPHEMERAL_VM_RECIPES,
  EMPTY_PROJECT_HOST_SETUP_OPTIONS,
  EMPTY_PROJECT_OPTIONS,
  type NewWorkspaceComposerCardProps
} from './new-workspace-composer-card-props'
import type { NeedsSetupProjectHostOption } from '../../../lib/workspace/creation/project-host-setup-options'
import { useNewContainerRunTarget } from './use-new-container-run-target'
import { connectRunTargetHost } from './connect-run-target-host'
import { getSshStatusLabel } from './new-workspace-composer-ssh-status'
import { useOsFileDropOwner } from '@/lib/files/drop/use-os-file-drop-owner'
import { appStoreActions } from '@/store/actions'

// Lazy-load the project-location browser outside boot; warming shares this module entry with the click.
const loadSetProjectLocationDialog = (): Promise<typeof SetProjectLocationDialogModule> =>
  import('@/components/new-workspace/project-location/SetProjectLocationDialog')

const SetProjectLocationDialog = lazyWithRetry(
  () =>
    loadSetProjectLocationDialog().then((module) => ({
      default: module.SetProjectLocationDialog
    })),
  { reloadKey: 'set-project-location-dialog' }
)

function allowsRunTargetPicker({
  projectLocked,
  noProjectRunOn,
  startPage
}: NewWorkspaceComposerCardProps): boolean {
  return (
    projectLocked !== true &&
    (startPage?.noProject?.selected !== true || Boolean(noProjectRunOn)) &&
    startPage?.showsHost !== false
  )
}

// oxlint-disable-next-line complexity -- each branch shows one optional row of the same form.
export default function NewWorkspaceComposerCard(
  props: NewWorkspaceComposerCardProps
): React.JSX.Element {
  const t = useTranslate()
  const {
    contextualTourSource,
    containerClassName,
    contentClassName,
    composerRef,
    nameInputRef,
    eligibleRepos,
    repoId,
    selectedRepoIsGit,
    onProjectHostSetupChange,
    selectedRepoSshStatus,
    setupConfig,
    setupControlsEnabled = true,
    selectedProjectId = null,
    parentWorktreeId,
    onParentWorktreeIdChange,
    selectedRepoExecutionHostId,
    selectedRepoProjectId,
    activeFolderWorkspaceId,
    onAddProjectOverride,
    onAddProjectEntryRequest,
    onNestedDialogOpenChange
  } = props
  const projectOptions = props.projectOptions ?? EMPTY_PROJECT_OPTIONS
  const projectHostSetupOptions = props.projectHostSetupOptions ?? EMPTY_PROJECT_HOST_SETUP_OPTIONS
  const ephemeralVmRecipes = props.ephemeralVmRecipes ?? EMPTY_EPHEMERAL_VM_RECIPES
  // Quick create has nowhere to show or send files, so it refuses them.
  const dropOwnerRef = React.useRef<HTMLElement | null>(null)
  const attachDropOwner = useOsFileDropOwner(dropOwnerRef, {
    kind: 'files',
    canAccept: false,
    onFiles: () => {}
  })
  const openModal = appStoreActions.openModal
  const projects = useAppStoreKey('projects')
  const repos = useAppStoreKey('repos')
  const nameInputFocusFrameRef = React.useRef<number | null>(null)
  const nameRowRef = React.useRef<HTMLDivElement>(null)
  const promptBoxRef = React.useRef<HTMLDivElement>(null)
  const { startPage } = props
  const onStartPage = Boolean(startPage)
  const handleSourceCleared = useLatestHandler(() => startPage?.source?.onCleared())
  const branchNameInputId = React.useId()
  const projectDescriptionId = React.useId()
  const sparseDraftKey = `${props.repoId}:${props.selectedRepoExecutionHostId ?? ''}`
  const [heldSparseDraft, setHeldSparseDraft] = React.useState<{
    key: string
    draft: SparsePresetDraft
  } | null>(null)
  const sparseDraft = heldSparseDraft?.key === sparseDraftKey ? heldSparseDraft.draft : null
  const ownsSparseSave = useLatestHandler(
    (draft: SparsePresetDraft, selected: string | null, savedId?: string) => {
      if (sparseDraft === draft && props.sparseSelectedPresetId === selected) {
        return true
      }
      const session = draft.editSession
      if (savedId && session) {
        // The session follows edits across remounts, even while another project is active.
        setHeldSparseDraft((current) =>
          current?.draft.editSession === session && current.draft.mode === 'new'
            ? { ...current, draft: { ...current.draft, mode: 'edit', presetId: savedId } }
            : current
        )
      }
      return false
    }
  )
  const handleSparseDraftChange = React.useCallback(
    (draft: SparsePresetDraft | null) =>
      setHeldSparseDraft((current) =>
        draft ? { key: sparseDraftKey, draft } : current?.key === sparseDraftKey ? null : current
      ),
    [sparseDraftKey]
  )
  const [heldDraftState, setHeldDraftState] = React.useState<{
    key: string
    state: SparsePresetDraftState
  } | null>(null)
  const handleSparseDraftStateChange = React.useCallback(
    (state: SparsePresetDraftState) =>
      setHeldDraftState((current) =>
        state === 'idle'
          ? current?.key === sparseDraftKey
            ? null
            : current
          : { key: sparseDraftKey, state }
      ),
    [sparseDraftKey]
  )
  const sparseDraftState =
    sparseDraft && heldDraftState?.key === sparseDraftKey ? heldDraftState.state : 'idle'
  // A thread in a workspace that is there already checks nothing out.
  const sparseHasUnsavedChanges = sparseDraftState === 'unsaved' && !startPage?.startsThread
  const [addRemoteHostMode, setAddRemoteHostMode] = React.useState<AddRemoteHostMode | null>(null)
  const [addWslDistro, setAddWslDistro] = React.useState<string>()
  const remoteHostDialogOpenRef = React.useRef(false)
  const handleRemoteHostModeChange = React.useCallback(
    (nextMode: AddRemoteHostMode | null): void => {
      const nextOpen = nextMode !== null
      if (remoteHostDialogOpenRef.current !== nextOpen) {
        remoteHostDialogOpenRef.current = nextOpen
        onNestedDialogOpenChange?.(nextOpen)
      }
      setAddRemoteHostMode(nextMode)
    },
    [onNestedDialogOpenChange]
  )
  const [setLocationOption, setSetLocationOption] =
    React.useState<NeedsSetupProjectHostOption | null>(null)
  // Retain the dialog while its cleared option drives the close animation.
  const [setLocationDialogMounted, setSetLocationDialogMounted] = React.useState(false)

  const selectedRepo = eligibleRepos.find((candidate) => candidate.id === repoId)
  const selectedRepoName = selectedRepo?.displayName ?? selectedRepo?.path ?? 'This project'
  const selectedProject = projectOptions.find((candidate) => candidate.id === selectedProjectId)
  const selectedProjectName = selectedProject?.displayName ?? selectedRepoName
  const defaultCloneUrl = resolveProjectCloneUrlPrefill(projects, repos, selectedProjectId)
  // Warm when a usable Set location row appears so reading the picker overlaps the chunk load.
  const hasSetLocationOption = projectHostSetupOptions.some(
    (option) => option.kind === 'needs-setup' && option.canSetLocation
  )
  React.useEffect(() => {
    if (hasSetLocationOption) {
      void loadSetProjectLocationDialog().catch(() => {})
    }
  }, [hasSetLocationOption])
  const { noProjectRunOn } = props
  const { moving, onNewContainer } = useNewContainerRunTarget(props)
  const createBlockedReason = moving
    ? t(
        'containerHost.composerMoving',
        'Starting the container. The first start takes a few minutes. Then you can create the workspace.'
      )
    : undefined
  const createDisabled = props.createDisabled || sparseHasUnsavedChanges || moving
  const shouldShowRunTargetPicker =
    Boolean(noProjectRunOn) ||
    ephemeralVmRecipes.length > 0 ||
    projectHostSetupOptions.some(
      (option) => option.kind === 'ready' || option.kind === 'needs-setup'
    )
  const sshStatusLabel = selectedRepoSshStatus
    ? getSshStatusLabel(selectedRepoSshStatus)
    : t('auto.components.NewWorkspaceComposerCard.notConnected', 'Not connected')
  const connectButtonLabel =
    selectedRepoSshStatus === 'disconnected' || selectedRepoSshStatus === null
      ? t('auto.components.NewWorkspaceComposerCard.connect', 'Connect')
      : t('auto.components.NewWorkspaceComposerCard.reconnect', 'Reconnect')
  const showSetupAgentStartupPolicy =
    setupControlsEnabled && setupConfig !== null && setupConfig.kind !== 'default-tabs'

  const cancelNameInputFocusFrame = React.useCallback((): void => {
    if (nameInputFocusFrameRef.current !== null) {
      cancelAnimationFrame(nameInputFocusFrameRef.current)
      nameInputFocusFrameRef.current = null
    }
  }, [])
  const setComposerNode = React.useCallback(
    (node: HTMLDivElement | null): void => {
      if (!node) {
        cancelNameInputFocusFrame()
      }
      attachDropOwner(node)
      if (composerRef) {
        composerRef.current = node
      }
    },
    [attachDropOwner, cancelNameInputFocusFrame, composerRef]
  )
  const focusNameInput = React.useCallback((): void => {
    cancelNameInputFocusFrame()
    nameInputFocusFrameRef.current = requestAnimationFrame(() => {
      nameInputFocusFrameRef.current = null
      if (onStartPage) {
        focusStartPageField(composerRef?.current)
        return
      }
      nameInputRef?.current?.focus()
    })
  }, [cancelNameInputFocusFrame, composerRef, nameInputRef, onStartPage])
  const handleAddProject = React.useCallback((): void => {
    if (onAddProjectOverride) {
      onAddProjectOverride()
      return
    }
    openModal('add-repo')
  }, [onAddProjectOverride, openModal])
  const handleAddProjectEntryRequest = React.useCallback(
    (entryRequest: AddRepoDialogEntryRequest): void => {
      if (onAddProjectEntryRequest) {
        onAddProjectEntryRequest(entryRequest)
        return
      }
      openModal('add-repo', { entryRequest })
    },
    [onAddProjectEntryRequest, openModal]
  )
  const handleSetLocation = React.useCallback(
    (option: NeedsSetupProjectHostOption): void => {
      setSetLocationDialogMounted(true)
      setSetLocationOption(option)
      onNestedDialogOpenChange?.(true)
    },
    [onNestedDialogOpenChange]
  )
  const handleSetLocationClose = React.useCallback((): void => {
    setSetLocationOption(null)
    onNestedDialogOpenChange?.(false)
  }, [onNestedDialogOpenChange])
  const handleSetLocationReady = React.useCallback(
    (setupId: string): void => {
      handleSetLocationClose()
      onProjectHostSetupChange?.(setupId)
    },
    [handleSetLocationClose, onProjectHostSetupChange]
  )
  const handleNamePlainEnter = React.useCallback((): void => {
    if (onStartPage) {
      focusStartPageField(composerRef?.current)
      return
    }
    const agentTrigger = composerRef?.current?.querySelector<HTMLElement>(
      '[data-agent-launch-picker-trigger="true"]'
    )
    agentTrigger?.focus()
  }, [composerRef, onStartPage])

  useWorkspaceCreationTour({
    enabled: projectOptions.length > 0 && Boolean(selectedProjectId),
    projectLocked: props.projectLocked === true,
    explicitSource: contextualTourSource
  })

  const isFolderWorkspaceTarget = selectedProject?.kind === 'project-group'
  const workspaceComposerKind = !isFolderWorkspaceTarget && selectedRepoIsGit ? 'git' : 'folder'

  const runTarget = {
    projectHostSetupOptions: noProjectRunOn?.options ?? projectHostSetupOptions,
    ephemeralVmRecipes: noProjectRunOn ? EMPTY_EPHEMERAL_VM_RECIPES : ephemeralVmRecipes,
    ...(noProjectRunOn && {
      selectedProjectHostSetupId: noProjectRunOn.hostId,
      selectedRepoExecutionHostId: noProjectRunOn.hostId,
      selectedEphemeralVmRecipeId: null,
      onEphemeralVmRecipeChange: undefined
    }),
    handleProjectHostSetupChange: (setupId: string) => {
      ;(noProjectRunOn ? noProjectRunOn.onChange : onProjectHostSetupChange)?.(setupId)
      if (startPage) {
        focusNameInput()
      }
    },
    handleAddSshHost: () => handleRemoteHostModeChange('ssh'),
    handleAddRemoteServer: () => handleRemoteHostModeChange('server'),
    handleAddWslDistro: (distro: string) => {
      setAddWslDistro(distro)
      handleRemoteHostModeChange('wsl')
    },
    handleConnectRunTargetHost: connectRunTargetHost,
    handleSetLocation,
    onNewContainer
  }
  const showTarget = shouldShowRunTargetPicker && allowsRunTargetPicker(props)
  const projectSection = (
    <NewWorkspaceComposerProjectSection
      {...props}
      {...runTarget}
      disabled={sparseHasUnsavedChanges || moving}
      projectOptions={projectOptions}
      projectDescriptionId={projectDescriptionId}
      onAddProject={handleAddProject}
      onAddProjectEntryRequest={handleAddProjectEntryRequest}
      handleOpenRemoteHostDialog={handleRemoteHostModeChange}
      focusNameInput={focusNameInput}
      shouldShowRunTargetPicker={showTarget}
      sshStatusLabel={sshStatusLabel}
      connectButtonLabel={connectButtonLabel}
      selectedProjectName={selectedProjectName}
    />
  )
  const nameSection = (
    <NewWorkspaceComposerNameSection
      {...props}
      startPage={
        startPage && {
          row: nameRowRef,
          onCleared: handleSourceCleared
        }
      }
      onNamePlainEnter={handleNamePlainEnter}
    />
  )
  const memberBranchesSection = (
    <ComposerMemberBaseBranchesSection
      key={JSON.stringify([
        selectedProjectId ?? selectedRepoProjectId,
        repoId,
        selectedRepoExecutionHostId,
        props.selectedEphemeralVmRecipeId
      ])}
      isVm={Boolean(props.selectedEphemeralVmRecipeId)}
      form={startPage?.draftScopeKey ?? null}
      projectId={selectedProjectId ?? selectedRepoProjectId}
      repoId={repoId}
      executionHostId={selectedRepoExecutionHostId}
    />
  )
  const advancedSection = (
    <NewWorkspaceComposerAdvancedSection
      {...props}
      onSparseDraftStateChange={handleSparseDraftStateChange}
      sparseDraftState={sparseDraftState}
      ownsSparseSave={ownsSparseSave}
      sparseDraft={sparseDraft}
      onSparseDraftChange={handleSparseDraftChange}
      branchNameInputId={branchNameInputId}
      flat={onStartPage}
      showSetupAgentStartupPolicy={showSetupAgentStartupPolicy}
      parentWorktreeId={parentWorktreeId}
      onParentWorktreeIdChange={onParentWorktreeIdChange}
      selectedRepoExecutionHostId={selectedRepoExecutionHostId}
      selectedRepoProjectId={selectedRepoProjectId}
      activeFolderWorkspaceId={activeFolderWorkspaceId}
    />
  )

  return (
    <div
      ref={setComposerNode}
      data-workspace-composer-root="true"
      data-workspace-composer-kind={workspaceComposerKind}
      data-sparse-preset-editing={sparseHasUnsavedChanges ? 'true' : undefined}
      className={cn(
        'flex min-h-0 min-w-0 flex-1 flex-col gap-1 rounded-md transition',
        containerClassName
      )}
    >
      {startPage ? (
        <startPage.Composer
          {...props}
          {...startPage}
          nameRow={nameRowRef}
          box={promptBoxRef}
          host={{ name: selectedProjectName, status: sshStatusLabel, connect: connectButtonLabel }}
          projectErrorId={projectDescriptionId}
          onAddProject={handleAddProject}
          disabledReason={
            sparseHasUnsavedChanges
              ? t(
                  'startPage.unsavedPreset',
                  'Unsaved checkout preset. Save or cancel it in the New workspace options to create.'
                )
              : createBlockedReason
          }
          projectSection={projectSection}
          runTargetSection={
            showTarget ? (
              <fieldset className="contents" disabled={sparseHasUnsavedChanges || moving}>
                <ComposerRunTarget {...props} {...runTarget} />
              </fieldset>
            ) : null
          }
          nameSection={nameSection}
          memberBranchesSection={memberBranchesSection}
          advancedSection={advancedSection}
          createDisabled={createDisabled}
        />
      ) : (
        <>
          <div className={cn('min-h-0 min-w-0 space-y-4 pt-3', contentClassName)}>
            {projectSection}
            {nameSection}
            {memberBranchesSection}
            <NewWorkspaceComposerAgentSection
              {...props}
              createDisabled={createDisabled}
              setupFailed={Boolean(
                import.meta.env.DEV && setupControlsEnabled && setupConfig && props.setupFailure
              )}
            />
            {advancedSection}
          </div>
          <div className="shrink-0 space-y-1 pt-2.5">
            <NewWorkspaceComposerFooter
              {...props}
              createDisabled={createDisabled}
              createDisabledReason={
                sparseHasUnsavedChanges
                  ? t(
                      'auto.components.NewWorkspaceComposerCard.unsavedPresetCreateHint',
                      'Unsaved preset changes. Save or cancel in Advanced to create.'
                    )
                  : createBlockedReason
              }
              submitShortcutModifierLabel={getScreenSubmitModifierLabel()}
            />
          </div>
        </>
      )}
      <AddRemoteHostDialog
        mode={addRemoteHostMode}
        onOpenChange={handleRemoteHostModeChange}
        wslDistro={addWslDistro}
      />
      {setLocationDialogMounted ? (
        <React.Suspense fallback={null}>
          <SetProjectLocationDialog
            option={setLocationOption}
            projectName={selectedProjectName}
            projectKind={selectedRepoIsGit ? 'git' : 'folder'}
            defaultCloneUrl={defaultCloneUrl}
            onClose={handleSetLocationClose}
            onReady={handleSetLocationReady}
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
