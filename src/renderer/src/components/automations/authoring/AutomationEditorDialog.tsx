import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import React from 'react'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  buildAgentLaunchRouteInput,
  selectAgentLaunchRouteView
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import {
  getLocalAgentPreflightContext,
  getLocalRepoProjectExecutionRuntimeContext
} from '@/runtime/hosts/preflight/local-preflight-context'
import { getProjectRuntimePreflightContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useAgentMenuLaunchFacts } from '@/components/agent/launch-menu/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import {
  useDetectedAgents,
  type AgentDetectionTarget
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useChatProgramFacts } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import {
  automationChatSupport,
  automationDraftSurface,
  automationLaunchWorkspace
} from './automation-launch-surface'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useManageProjectsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { listedAgentIds } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  AutomationLaunchPreferences,
  AutomationLaunchSetupPatch
} from '../../../../../shared/automations/launch/automation-launch-types'
import type {
  AutomationBotTarget,
  AutomationSchedulePreset,
  AutomationWorkspaceMode
} from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AutomationEventTrigger } from '../../../../../shared/automation-event-triggers'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { closeUnfocusedMonacoFindOrPreventDialogDismiss } from '@/components/editor/monaco/monaco-find-widget'
import { AutomationOwnerConflictNotice } from '../hosts/AutomationOwnerConflictNotice'
import type { AutomationActionNotice } from '../hosts/automation-row-action-dispatch'
import type { AutomationHostRecoveryAction } from '../hosts/automation-host-status-descriptors'
import type { AutomationCreateDestinationControl } from './use-automation-create-destination'
import { AutomationEditorDialogFooter } from './AutomationEditorDialogFooter'
import { AutomationEditorDialogHeader } from './AutomationEditorDialogHeader'
import { getAutomationPromptEditorRoot } from './AutomationEditorPromptEditor'
import { AutomationEditorPromptSection } from './AutomationEditorPromptSection'
import { AutomationEditorSettingsSidebar } from './AutomationEditorSettingsSidebar'
import { getAutomationTemplates, type AutomationTemplate } from './automation-templates'

export const AUTOMATION_EDITOR_PICKER_TRIGGER_CLASS =
  'border-input bg-input/30 shadow-xs hover:bg-accent/60 dark:bg-input/30 dark:hover:bg-input/50'

export type AutomationDraft = {
  name: string
  prompt: string
  agentId: TuiAgent
  surface?: 'chat' | 'terminal'
  /** Saved as-is; empty means none. */
  extraAgentArgs: string
  /** Set when the automation runs as a bot; the project, workspace, session and agent are then the bot's. */
  bot: AutomationBotTarget | null
  /** The host listing the picked bot: ids are random per host, so the id alone can name two. */
  botHostId?: ExecutionHostId
  launchPreferences?: AutomationLaunchPreferences
  agentArgs?: string | null
  launchSetupPatch?: AutomationLaunchSetupPatch & { legacyOnly?: true }
  launchArgumentsInput?: { kind: 'legacy' | 'supplemental'; value: string }
  projectId: string
  workspaceMode: AutomationWorkspaceMode
  workspaceId: string
  baseBranch: string
  setupDecision?: Extract<SetupDecision, 'run' | 'skip'>
  reuseSession: boolean
  precheckCommand: string
  precheckTimeoutSeconds: string
  preset: AutomationSchedulePreset
  time: string
  dayOfWeek: string
  customSchedule: string
  // Validate new input strictly; do not re-judge a saved cadence that still runs.
  savedSchedule: string | null
  missedRunGraceMinutes: string
  scheduleWarning: string | null
  /** The bot automation being edited, as saved: its chat changes it, so a handoff names this, not unsaved input. */
  savedBotAutomation?: { name: string; botId: string; on: readonly AutomationEventTrigger[] }
  /** Runs only on its events: saving keeps it without a schedule. */
  eventsOnly?: boolean
}

type AutomationEditBaseline = { draftKey: string; hostKey: string | null }

function automationDraftKey(draft: AutomationDraft): string {
  // Leaving Custom keeps its cron text, which no longer affects a non-custom schedule.
  return JSON.stringify(draft.preset === 'custom' ? draft : { ...draft, customSchedule: '' })
}

type AutomationEditorDialogProps = {
  launchAuthority?: AutomationAuthorityRef
  open: boolean
  isEditing: boolean
  isSaving: boolean
  canSave: boolean
  repos: readonly Repo[]
  projectHostSetups: readonly ProjectHostSetup[]
  automationYamlHooksByRepoKey: Record<string, OrcaHooks | null>
  getAutomationHooksCacheKey: (repoId: string) => string
  repoMap: Map<string, Repo>
  worktrees: Worktree[]
  settings: GlobalSettings | null
  draft: AutomationDraft
  bots: readonly Bot[]
  /** Present only while creating an Orca automation. */
  createDestination?: AutomationCreateDestinationControl
  /** Present only while editing an Orca automation; selecting another host moves the record. */
  editDestination?: AutomationCreateDestinationControl
  /** Why a save was refused. Belongs here rather than on the page: this dialog covers it. */
  notice?: AutomationActionNotice | null
  onNoticeRecover?: (action: AutomationHostRecoveryAction) => void
  onNoticeDismiss?: () => void
  onProjectChange: (projectId: string) => void
  getRepoHostLabel?: (repo: Repo) => string | null | undefined
  allowAddProject?: boolean
  onOpenChange: (open: boolean) => void
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
  onSetupDecisionTouched: () => void
  onApplyTemplate: (template: AutomationTemplate) => void
  onSave: () => void
}

export function AutomationEditorDialog({
  launchAuthority,
  open,
  isEditing,
  isSaving,
  canSave,
  repos,
  projectHostSetups,
  automationYamlHooksByRepoKey,
  getAutomationHooksCacheKey,
  repoMap,
  worktrees,
  settings,
  draft,
  bots,
  createDestination,
  editDestination,
  notice,
  onNoticeRecover,
  onNoticeDismiss,
  onProjectChange,
  getRepoHostLabel,
  allowAddProject,
  onOpenChange,
  onDraftChange,
  onSetupDecisionTouched,
  onApplyTemplate,
  onSave
}: AutomationEditorDialogProps): React.JSX.Element {
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const dialogContentRef = React.useRef<HTMLDivElement>(null)
  const isCreateMode = !isEditing
  const selectedDestination = isCreateMode ? createDestination : editDestination
  const hostKey =
    selectedDestination?.resolution.status === 'ready'
      ? selectedDestination.resolution.entry.stableKey
      : null
  // Baseline at the first user edit, after opening effects have filled project/workspace/setup defaults.
  const [editBaseline, setEditBaseline] = React.useState<AutomationEditBaseline | null>(null)
  const [savedAgentId, setSavedAgentId] = React.useState<TuiAgent | null>(
    open && isEditing ? draft.agentId : null
  )
  if (!open && (editBaseline || savedAgentId !== null)) {
    setEditBaseline(null)
    setSavedAgentId(null)
  } else if (open && isEditing && savedAgentId === null) {
    setSavedAgentId(draft.agentId)
  }
  const isDirty =
    editBaseline !== null &&
    (editBaseline.hostKey !== hostKey || editBaseline.draftKey !== automationDraftKey(draft))
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => isDirty)
  const handleManageProjects = useManageProjectsSettingsAction(isDirty)
  const markUserEdit = (): void => {
    setEditBaseline((current) => current ?? { draftKey: automationDraftKey(draft), hostKey })
  }
  const handleDraftChange = (updater: (current: AutomationDraft) => AutomationDraft): void => {
    markUserEdit()
    onDraftChange(updater)
  }
  const handleProjectChange = (projectId: string): void => {
    markUserEdit()
    onProjectChange(projectId)
  }
  const destination = selectedDestination && {
    ...selectedDestination,
    onSelect: (stableKey: string) => {
      markUserEdit()
      selectedDestination.onSelect(stableKey)
    }
  }
  const launchWorkspace = automationLaunchWorkspace(draft, destination?.resolution)
  useChatProgramFacts(launchWorkspace, open)
  const routeState = useAppStoreWithHostStatuses(selectAgentLaunchRouteView)
  const chatSupported = automationChatSupport(routeState, draft, launchWorkspace)
  const surface = automationDraftSurface(draft, settings, chatSupported)
  const probeAgents = open && !draft.bot
  const route = buildAgentLaunchRouteInput(routeState, {
    agent: draft.agentId,
    workspace: launchWorkspace
  })
  const host = parseExecutionHostId(route.executionHostId)
  const localWorktreeId =
    launchWorkspace.worktreeId ??
    worktrees.find((worktree) => worktree.repoId === draft.projectId)?.id
  const localContextKey = useAppStateValue((s) => {
    if (!probeAgents || host?.kind !== 'local') {
      return undefined
    }
    if (!localWorktreeId && draft.projectId) {
      const repoRuntime = getLocalRepoProjectExecutionRuntimeContext(s, draft.projectId)
      if (repoRuntime) {
        return localAgentInventoryContextKey(getProjectRuntimePreflightContext(repoRuntime), false)
      }
    }
    return localAgentInventoryContextKey(
      getLocalAgentPreflightContext(s, undefined, undefined, localWorktreeId),
      false
    )
  })
  const detectionTarget: AgentDetectionTarget | undefined = !probeAgents
    ? undefined
    : host?.kind === 'runtime'
      ? {
          kind: 'runtime',
          environmentId: host.environmentId,
          worktreeId: launchWorkspace.worktreeId
        }
      : host?.kind === 'ssh'
        ? { kind: 'ssh', connectionId: host.targetId }
        : host?.kind === 'local'
          ? {
              kind: 'local',
              worktreeId: localWorktreeId,
              contextKey: localContextKey
            }
          : undefined
  const { detectedIds } = useDetectedAgents(detectionTarget, 'enabled')
  const launchFacts = useAgentMenuLaunchFacts(launchWorkspace)
  const { settings: hostSettings } = useHostAgentMenuSettings(
    probeAgents ? launchFacts : null,
    settings,
    probeAgents,
    probeAgents
  )
  const effectiveDisabledAgents = hostSettings?.disabledTuiAgents
  const visibleAgents = React.useMemo(() => {
    const catalog = getAgentCatalog()
    const kept =
      savedAgentId && savedAgentId !== draft.agentId ? [draft.agentId, savedAgentId] : draft.agentId
    const listed = new Set(
      listedAgentIds({
        detected: detectedIds,
        disabled: effectiveDisabledAgents,
        order: catalog.map((agent) => agent.id),
        kept
      })
    )
    return catalog.filter((agent) => listed.has(agent.id))
  }, [detectedIds, draft.agentId, effectiveDisabledAgents, savedAgentId])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        surface="panel"
        className="@container flex h-[min(880px,90vh)] w-[min(1080px,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] flex-col overflow-hidden sm:max-w-[1080px]"
        aria-describedby={undefined}
        ref={dialogContentRef}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
        }}
        onEscapeKeyDown={(event) => {
          // Radix listens on document; scope editor lookup through the dialog ref rather than currentTarget.
          const dialog =
            dialogContentRef.current ??
            (event.target instanceof Element
              ? event.target.closest('[data-slot="dialog-content"]')
              : null)
          if (
            closeUnfocusedMonacoFindOrPreventDialogDismiss({
              root: getAutomationPromptEditorRoot(dialog),
              eventTarget: event.target
            })
          ) {
            event.preventDefault()
          }
        }}
      >
        <AutomationEditorDialogHeader
          isEditing={isEditing}
          isCreateMode={isCreateMode}
          templateOpen={templateOpen}
          templates={getAutomationTemplates()}
          onTemplateOpenChange={setTemplateOpen}
          onApplyTemplate={(template) => {
            markUserEdit()
            onApplyTemplate(template)
            setTemplateOpen(false)
          }}
        />

        <div className="flex min-h-0 flex-1 flex-col scrollbar-sleek @max-[35rem]:overflow-y-auto @min-[35rem]:flex-row">
          <AutomationEditorPromptSection
            draft={draft}
            onDraftChange={handleDraftChange}
            onDismiss={() => onOpenChange(false)}
          />
          <AutomationEditorSettingsSidebar
            launchWorkspace={launchWorkspace}
            launchAuthority={launchAuthority}
            destination={destination}
            surface={surface}
            chatSupported={chatSupported}
            repos={repos}
            projectHostSetups={projectHostSetups}
            automationYamlHooksByRepoKey={automationYamlHooksByRepoKey}
            getAutomationHooksCacheKey={getAutomationHooksCacheKey}
            repoMap={repoMap}
            worktrees={worktrees}
            settings={settings}
            draft={draft}
            visibleAgents={visibleAgents}
            pickerTriggerClassName={AUTOMATION_EDITOR_PICKER_TRIGGER_CLASS}
            onProjectChange={handleProjectChange}
            getRepoHostLabel={getRepoHostLabel}
            allowAddProject={allowAddProject}
            onDraftChange={handleDraftChange}
            onSetupDecisionTouched={onSetupDecisionTouched}
            bots={bots}
            isEditing={isEditing}
            onClose={() => onOpenChange(false)}
            onManageProjects={handleManageProjects}
          />
        </div>

        <AutomationOwnerConflictNotice
          notice={notice ?? null}
          className="mx-5 mb-1"
          onRecover={onNoticeRecover}
          onDismiss={onNoticeDismiss}
        />

        <AutomationEditorDialogFooter
          isEditing={isEditing}
          isSaving={isSaving}
          canSave={canSave && (surface !== 'chat' || chatSupported === true)}
          hasProjects={repos.length > 0 || draft.bot !== null}
          onOpenChange={onOpenChange}
          onSave={onSave}
        />
      </DialogContent>
    </Dialog>
  )
}
