import { StartPageProjectPicker } from '../project-selection/StartPageProjectPicker'
import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'
import React, { useMemo } from 'react'
import { FolderPlus, LoaderCircle, PlugZap } from 'lucide-react'
import type { AddRemoteHostMode } from '@/components/sidebar/host-admission/ssh/AddRemoteHostDialog'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import { AddProjectMenu } from '@/components/sidebar/project-admission/menu/AddProjectMenu'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import ProjectCombobox from '@/components/new-workspace/project-selection/ProjectCombobox'
import { ProjectOptionMark } from '../project-selection/ProjectComboboxRow'
import { COMBOBOX_FIELD_SHELL } from '../type-ahead/type-ahead-combobox-styles'
import type { ProjectComboboxAddProjectMenu } from '../project-selection/ProjectComboboxAddProjectOption'
import WorkspaceRunTargetCombobox, {
  type NewContainerRow
} from '../run-target/WorkspaceRunTargetCombobox'
import {
  openManageHostsSettings,
  openManageProjectsSettings
} from '../type-ahead/manage-settings-navigation'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getSelectedNewWorkspaceProjectOptionId } from '@/lib/workspace/creation/new-workspace-project-options'
import { resolveComposerAddProjectDefaultHostId } from '../project-selection/composer-add-project-default-host'
import type { EphemeralVmRecipeOption } from '../run-target/run-target-options'
import type { NeedsSetupProjectHostOption } from '../../../lib/workspace/creation/project-host-setup-options'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'
import { EMPTY_PROJECT_OPTIONS } from './new-workspace-composer-card-props'

type ComposerRunTargetProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'selectedProjectHostSetupId'
  | 'selectedRepoExecutionHostId'
  | 'onEphemeralVmRecipeChange'
  | 'selectedEphemeralVmRecipeId'
  | 'onManageHosts'
> & {
  /** The start page's chips: its messages go under all of them, and × leaves the project. */
  startPage?: Pick<
    StartPageComposerProps,
    'noProject' | 'projectChips' | 'draftScopeKey' | 'showOnlySelectedProject'
  >
  projectHostSetupOptions: NewWorkspaceComposerCardProps['projectHostSetupOptions']
  ephemeralVmRecipes: EphemeralVmRecipeOption[]
  handleProjectHostSetupChange: (setupId: string) => void
  handleAddSshHost: () => void
  handleAddRemoteServer: () => void
  /** A distro picked under Add host › WSL distro; the Add WSL distro dialog sets it up. */
  handleAddWslDistro?: (distro: string) => void
  handleConnectRunTargetHost: (option: NeedsSetupProjectHostOption) => Promise<void>
  handleSetLocation: (option: NeedsSetupProjectHostOption) => void
  newContainer?: NewContainerRow
}

type NewWorkspaceComposerProjectSectionProps = ComposerRunTargetProps &
  Pick<
    NewWorkspaceComposerCardProps,
    | 'projectOptions'
    | 'selectedProjectId'
    | 'onProjectChange'
    | 'projectError'
    | 'showAddProjectButton'
    | 'projectLocked'
    | 'projectLabel'
    | 'projectPlaceholder'
    | 'emptyProjectMessage'
    | 'selectedRepoConnectionId'
    | 'selectedRepoRequiresConnection'
    | 'selectedRepoConnectInProgress'
    | 'onConnectSelectedRepo'
    | 'ephemeralVmRecipeError'
    | 'onManageProjects'
  > & {
    disabled?: boolean
    projectDescriptionId: string
    onAddProject: () => void
    onAddProjectEntryRequest?: (request: AddRepoDialogEntryRequest) => void
    handleOpenRemoteHostDialog?: (mode: AddRemoteHostMode) => void
    focusNameInput: () => void
    shouldShowRunTargetPicker: boolean
    sshStatusLabel: string
    connectButtonLabel: string
    selectedProjectName: string
  }

// oxlint-disable-next-line complexity -- each branch shows one optional row of the same form.
export function NewWorkspaceComposerProjectSection(
  props: NewWorkspaceComposerProjectSectionProps
): React.JSX.Element {
  const {
    disabled = false,
    startPage,
    projectOptions = EMPTY_PROJECT_OPTIONS,
    selectedProjectId = null,
    onProjectChange,
    projectError,
    showAddProjectButton = true,
    projectLocked = false,
    projectLabel,
    projectPlaceholder,
    emptyProjectMessage,
    projectDescriptionId,
    onAddProject,
    onAddProjectEntryRequest,
    handleOpenRemoteHostDialog,
    focusNameInput,
    shouldShowRunTargetPicker,
    projectHostSetupOptions,
    selectedProjectHostSetupId,
    selectedRepoExecutionHostId,
    selectedEphemeralVmRecipeId = null,
    ephemeralVmRecipeError,
    selectedRepoRequiresConnection,
    selectedRepoConnectionId,
    selectedRepoConnectInProgress,
    onConnectSelectedRepo,
    sshStatusLabel,
    connectButtonLabel,
    selectedProjectName,
    onManageProjects = openManageProjectsSettings
  } = props
  const t = useTranslate()
  const addProjectLabel = t('auto.components.NewWorkspaceComposerCard.d6b0a96f32', 'Add project')
  const defaultAddProjectHostId = useMemo(
    () =>
      resolveComposerAddProjectDefaultHostId({
        projectHostSetupOptions,
        selectedProjectHostSetupId,
        selectedRepoExecutionHostId,
        selectedEphemeralVmRecipeId
      }),
    [
      projectHostSetupOptions,
      selectedEphemeralVmRecipeId,
      selectedProjectHostSetupId,
      selectedRepoExecutionHostId
    ]
  )
  // Why: the combobox cascade lives inside a popover that closes before a remote-host dialog
  // could open, so it needs the caller-owned dialog; otherwise fall back to the plain row.
  const comboboxAddProjectMenu = useMemo<ProjectComboboxAddProjectMenu | undefined>(
    () =>
      onAddProjectEntryRequest && handleOpenRemoteHostDialog
        ? {
            defaultHostId: defaultAddProjectHostId,
            onOpenEntryRequest: onAddProjectEntryRequest,
            onOpenRemoteHostDialog: handleOpenRemoteHostDialog
          }
        : undefined,
    [defaultAddProjectHostId, handleOpenRemoteHostDialog, onAddProjectEntryRequest]
  )
  const noProject = startPage?.noProject
  const selectedProjectOptionId = getSelectedNewWorkspaceProjectOptionId(
    projectOptions,
    selectedProjectId,
    selectedProjectHostSetupId,
    selectedRepoExecutionHostId
  )
  const selectedProjectOption = useMemo(
    () => projectOptions.find((option) => option.id === selectedProjectOptionId) ?? null,
    [projectOptions, selectedProjectOptionId]
  )
  const picker = {
    options: projectOptions,
    value: noProject?.selected ? null : selectedProjectOptionId,
    onValueChange: onProjectChange,
    onValueSelected: focusNameInput,
    onAddProject: comboboxAddProjectMenu ? undefined : onAddProject,
    onManageProjects: () =>
      onManageProjects(
        selectedProjectOption?.kind === 'project' ? (selectedProjectOption.repo?.id ?? null) : null
      ),
    addProjectMenu: comboboxAddProjectMenu,
    invalid: Boolean(projectError),
    describedBy: projectDescriptionId
  }
  if (startPage && !projectLocked) {
    return (
      <StartPageProjectPicker
        {...picker}
        disabled={disabled}
        scope={startPage.draftScopeKey}
        projects={startPage.projectChips}
        pinnedProject={startPage.showOnlySelectedProject ? selectedProjectOption : null}
        chatSelected={noProject?.selected === true}
        onChat={noProject?.onSelect}
        onNewChat={noProject?.onNewChat}
      />
    )
  }
  return (
    <fieldset disabled={disabled} className="space-y-1">
      <div className={cn('grid gap-3', shouldShowRunTargetPicker && 'grid-cols-2')}>
        <div className="min-w-0 space-y-1">
          <div className="flex h-5 items-center justify-between gap-2">
            <label className="text-xs font-medium text-muted-foreground">
              {projectLabel ?? t('auto.components.NewWorkspaceComposerCard.969a8bff66', 'Project')}
            </label>
            {showAddProjectButton && !projectLocked ? (
              onAddProjectEntryRequest ? (
                <AddProjectMenu
                  side="bottom"
                  align="end"
                  tooltipLabel={addProjectLabel}
                  tooltipSide="top"
                  defaultHostId={defaultAddProjectHostId}
                  onOpenEntryRequest={onAddProjectEntryRequest}
                  onOpenRemoteHostDialog={handleOpenRemoteHostDialog}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
                    aria-label={addProjectLabel}
                  >
                    <FolderPlus className="size-3" />
                  </Button>
                </AddProjectMenu>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={onAddProject}
                      className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
                      aria-label={addProjectLabel}
                    >
                      <FolderPlus className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={6}>
                    {addProjectLabel}
                  </TooltipContent>
                </Tooltip>
              )
            ) : null}
          </div>
          <div className="space-y-1" data-contextual-tour-target="workspace-creation-project">
            {projectLocked ? (
              <div
                data-project-combobox-locked="true"
                aria-disabled="true"
                aria-describedby={projectDescriptionId}
                className={cn(
                  COMBOBOX_FIELD_SHELL,
                  'h-9 w-full cursor-default border-input bg-muted/40 text-sm text-foreground/90 opacity-90'
                )}
              >
                {selectedProjectOption ? (
                  <ProjectOptionMark option={selectedProjectOption} />
                ) : null}
                <span className="min-w-0 flex-1 truncate">
                  {selectedProjectOption?.displayName ??
                    selectedProjectName ??
                    projectPlaceholder ??
                    t('auto.components.NewWorkspaceComposerCard.dccd26d4e4', 'Choose project')}
                </span>
              </div>
            ) : (
              <ProjectCombobox
                {...picker}
                placeholder={
                  projectPlaceholder ??
                  t('auto.components.NewWorkspaceComposerCard.dccd26d4e4', 'Choose project')
                }
                triggerClassName="h-9 w-full border-input text-sm focus:border-ring focus:ring-[3px] focus:ring-ring/50"
              />
            )}
            <Collapse open={!startPage && Boolean(projectError)} className="-mt-1 flow-root">
              {projectError && !startPage ? (
                <p
                  id={projectDescriptionId}
                  className="wrap-anywhere pt-1 text-[11px] text-destructive"
                >
                  {projectError}
                </p>
              ) : null}
            </Collapse>
            {!startPage && !projectError && projectOptions.length === 0 ? (
              <p id={projectDescriptionId} className="text-[11px] text-muted-foreground">
                {emptyProjectMessage ??
                  t(
                    'auto.components.NewWorkspaceComposerCard.addProjectBeforeWorkspace',
                    'Add a project before creating a workspace.'
                  )}
              </p>
            ) : null}
          </div>
        </div>
        {shouldShowRunTargetPicker ? (
          <div className="min-w-0 space-y-1">
            <label className="flex h-5 min-w-0 items-center truncate text-xs font-medium text-muted-foreground">
              {t('auto.components.NewWorkspaceComposerCard.runOn', 'Run on')}
            </label>
            <ComposerRunTarget {...props} />
            <Collapse
              open={!startPage && Boolean(ephemeralVmRecipeError)}
              className="-mt-1 flow-root"
            >
              {ephemeralVmRecipeError && !startPage ? (
                <p className="pt-1 whitespace-pre-line text-[11px] text-destructive">
                  {ephemeralVmRecipeError}
                </p>
              ) : null}
            </Collapse>
          </div>
        ) : null}
      </div>
      <Collapse
        open={!startPage && !shouldShowRunTargetPicker && Boolean(ephemeralVmRecipeError)}
        className="-mt-1 flow-root"
      >
        {!startPage && !shouldShowRunTargetPicker && ephemeralVmRecipeError ? (
          <p className="pt-1 whitespace-pre-line text-2xs text-destructive">
            {ephemeralVmRecipeError}
          </p>
        ) : null}
      </Collapse>
      <Collapse
        open={Boolean(!startPage && selectedRepoRequiresConnection && selectedRepoConnectionId)}
        className="-mt-1 flow-root"
      >
        <div className="pt-1">
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-muted/35 px-3 py-2"
          >
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-foreground">
                {t('auto.components.NewWorkspaceComposerCard.connectProject', 'Connect {{name}}', {
                  name: selectedProjectName
                })}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{sshStatusLabel}</div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void onConnectSelectedRepo()}
              disabled={selectedRepoConnectInProgress}
              className="shrink-0"
            >
              {selectedRepoConnectInProgress ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <PlugZap className="size-3.5" />
              )}
              {selectedRepoConnectInProgress
                ? t('auto.components.NewWorkspaceComposerCard.f660aa1454', 'Connecting')
                : connectButtonLabel}
            </Button>
          </div>
        </div>
      </Collapse>
    </fieldset>
  )
}

export function ComposerRunTarget({
  projectHostSetupOptions,
  selectedProjectHostSetupId,
  selectedRepoExecutionHostId,
  selectedEphemeralVmRecipeId = null,
  handleProjectHostSetupChange,
  ephemeralVmRecipes,
  onEphemeralVmRecipeChange,
  handleAddSshHost,
  handleAddRemoteServer,
  handleAddWslDistro,
  onManageHosts = openManageHostsSettings,
  handleConnectRunTargetHost,
  handleSetLocation,
  newContainer,
  startPage
}: ComposerRunTargetProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <WorkspaceRunTargetCombobox
      hostOptions={projectHostSetupOptions ?? []}
      heading={
        startPage ? t('auto.components.NewWorkspaceComposerCard.runOn', 'Run on') : undefined
      }
      hostValue={selectedProjectHostSetupId ?? null}
      hostExecutionHostId={selectedRepoExecutionHostId}
      onHostChange={handleProjectHostSetupChange}
      recipes={ephemeralVmRecipes}
      recipeValue={selectedEphemeralVmRecipeId}
      onRecipeChange={onEphemeralVmRecipeChange}
      onAddSshHost={handleAddSshHost}
      onAddRemoteServer={handleAddRemoteServer}
      onAddWslDistro={handleAddWslDistro ? (distro) => handleAddWslDistro(distro.name) : undefined}
      onManageHosts={onManageHosts}
      onConnectHost={handleConnectRunTargetHost}
      onSetLocation={handleSetLocation}
      newContainer={newContainer}
    />
  )
}
