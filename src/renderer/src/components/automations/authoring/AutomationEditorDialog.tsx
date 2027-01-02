import { useSubmitAttempt } from '@/components/ui/field-error'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { AutomationRunSessionClose } from '#shared/automations/history/automation-run-session'
import React from 'react'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectAgentLaunchRouteView } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { useChatProgramFacts } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import {
  automationChatSupport,
  automationDraftSurface,
  automationLaunchWorkspace
} from './automation-launch-surface'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import { useManageProjectsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { listedAgentIds } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import type {
  AutomationLaunchPreferences,
  AutomationLaunchSetupPatch
} from '../../../../../shared/automations/launch/automation-launch-types'
import type {
  Automation,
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
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { closeUnfocusedMonacoFindOrPreventDialogDismiss } from '@/components/editor/monaco/monaco-find-widget'
import { botTargetError } from './automation-validation'
import { AutomationOwnerConflictNotice } from '../hosts/AutomationOwnerConflictNotice'
import type { AutomationActionNotice } from '../hosts/automation-row-action-dispatch'
import type { AutomationHostRecoveryAction } from '../hosts/automation-host-status-descriptors'
import type { AutomationCreateDestinationControl } from './use-automation-create-destination'
import { AutomationDraftDecision, type DraftDecision } from './AutomationDraftDecision'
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
  agentId: Automation['agentId']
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
  reuseSession?: boolean
  /** Absent on a new automation: its runs follow the Settings defaults. */
  runSessionClose?: AutomationRunSessionClose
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
  return JSON.stringify({
    ...draft,
    ...(draft.preset === 'custom' ? {} : { customSchedule: '' }),
    eventsOnly: draft.eventsOnly === true
  })
}

type AutomationEditorDialogProps = {
  launchAuthority?: AutomationAuthorityRef
  open: boolean
  isEditing: boolean
  targetEdited?: boolean
  recordedTargetSelected?: boolean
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
  targetEdited = false,
  recordedTargetSelected = false,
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
  const [attempted, setAttempted] = useSubmitAttempt(open)
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const [decision, setDecision] = React.useState<{
    action: DraftDecision
    trigger: HTMLElement | null
    afterDiscard?: () => void
  } | null>(null)
  const openerRef = React.useRef<HTMLElement>(null)
  const lastEditorFocus = React.useRef<HTMLElement>(null)
  const templateButtonRef = React.useRef<HTMLButtonElement>(null)
  const nameRef = React.useRef<HTMLTextAreaElement>(null)
  const promptRef = React.useRef<{ focus: () => void }>(null)
  const dialogContentRef = React.useRef<HTMLDivElement>(null)
  const isCreateMode = !isEditing
  const missingWorkspace =
    (isCreateMode || targetEdited) &&
    !draft.bot &&
    draft.workspaceMode === 'existing' &&
    (!draft.workspaceId ||
      (!recordedTargetSelected && !worktrees.some((worktree) => worktree.id === draft.workspaceId)))
  const selectedDestination = isCreateMode ? createDestination : editDestination
  const hostKey =
    selectedDestination?.resolution.status === 'ready'
      ? selectedDestination.resolution.entry.stableKey
      : null
  // Baseline at the first user edit, after opening effects have filled project/workspace/setup defaults.
  const [editBaseline, setEditBaseline] = React.useState<AutomationEditBaseline | null>(null)
  if (!open && (editBaseline || decision || templateOpen)) {
    setDecision(null)
    setTemplateOpen(false)
    setEditBaseline(null)
  }
  const isDirty =
    editBaseline !== null &&
    (editBaseline.hostKey !== hostKey || editBaseline.draftKey !== automationDraftKey(draft))
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => isDirty)
  const handleManageProjects = useManageProjectsSettingsAction(isDirty)
  const markUserEdit = (): void => {
    setEditBaseline((current) => current ?? { draftKey: automationDraftKey(draft), hostKey })
  }
  const requestOpenChange = (next: boolean, afterDiscard?: () => void): void => {
    if (isSaving) {
      return
    }
    if (!next && isDirty) {
      setDecision({ action: 'discard', trigger: lastEditorFocus.current, afterDiscard })
      return
    }
    onOpenChange(next)
    afterDiscard?.()
  }
  const applyTemplate = (template: AutomationTemplate): void => {
    markUserEdit()
    onApplyTemplate(template)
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
  const visibleAgents = React.useMemo(() => {
    const catalog = getAgentCatalog()
    const enabledIds = new Set(
      listedAgentIds({
        detected: catalog.map((agent) => agent.id),
        disabled: settings?.disabledTuiAgents,
        kept: isTuiAgent(draft.agentId) ? draft.agentId : undefined
      })
    )
    return catalog.filter((agent) => enabledIds.has(agent.id))
  }, [draft.agentId, settings?.disabledTuiAgents])

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <DialogContent
        busy={isSaving}
        data-unsaved-draft={isDirty || undefined}
        surface="opaque-panel"
        className="@container flex h-[min(880px,90vh)] w-[min(1080px,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] flex-col overflow-hidden sm:max-w-[1080px]"
        aria-describedby={undefined}
        ref={dialogContentRef}
        onFocusCapture={(event) => {
          if (event.currentTarget.contains(event.target)) {
            lastEditorFocus.current = event.target
          }
        }}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          openerRef.current = currentFocusTarget()
          // A named automation keeps its name safe from stray keys, as New bot does with a template's.
          const first = draft.name ? dialogContentRef : nameRef
          first.current?.focus()
        }}
        onCloseAutoFocus={() => returnFocusFromBody(openerRef.current)}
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
          isSaving={isSaving}
          templateButtonRef={templateButtonRef}
          templateOpen={templateOpen && !isSaving}
          templates={getAutomationTemplates()}
          onTemplateOpenChange={setTemplateOpen}
          onApplyTemplate={(template) => {
            setTemplateOpen(false)
            if (draft.name.trim() || draft.prompt.trim() || isDirty) {
              setDecision({ action: template, trigger: templateButtonRef.current })
            } else {
              applyTemplate(template)
            }
          }}
        />

        <div
          inert={isSaving}
          className="flex min-h-0 flex-1 flex-col scrollbar-sleek @max-[35rem]:overflow-y-auto @min-[35rem]:flex-row"
        >
          <AutomationEditorPromptSection
            nameRef={nameRef}
            promptRef={promptRef}
            invalid={attempted && !draft.prompt.trim()}
            draft={draft}
            onDraftChange={handleDraftChange}
            onDismiss={() => requestOpenChange(false)}
          />
          <AutomationEditorSettingsSidebar
            workspaceInvalid={attempted && missingWorkspace}
            attempted={attempted}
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
            onClose={(afterDiscard) => requestOpenChange(false, afterDiscard)}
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
          // The form keeps its text while it fades out, so a double click must not save it twice.
          canSave={open && canSave && (surface !== 'chat' || chatSupported === true)}
          hasProjects={repos.length > 0 || draft.bot !== null}
          onOpenChange={requestOpenChange}
          onSave={() => {
            setAttempted(true)
            if (
              !draft.prompt.trim() ||
              (draft.bot && botTargetError(draft.bot)) ||
              missingWorkspace
            ) {
              requestAnimationFrame(() => {
                const field =
                  dialogContentRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
                field?.scrollIntoView({ block: 'center' })
                if (!draft.prompt.trim()) {
                  promptRef.current?.focus()
                } else {
                  field?.focus({ preventScroll: true })
                }
              })
              return
            }
            onSave()
          }}
        />
        {decision && (
          <AutomationDraftDecision
            decision={decision.action}
            trigger={decision.trigger}
            draft={draft}
            onCancel={() => setDecision(null)}
            onConfirm={() => {
              setDecision(null)
              if (decision.action === 'discard') {
                onOpenChange(false)
                decision.afterDiscard?.()
              } else {
                applyTemplate(decision.action)
              }
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
