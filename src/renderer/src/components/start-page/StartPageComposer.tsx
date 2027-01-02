import { projectShortcutLimit } from '@/lib/workspace/creation/start-page-project-shortcut'
import { createRef, useId, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ArrowUp, LoaderCircle } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatSendShortcut } from '#shared/native-chat/input/composer/native-chat-send-shortcut'
import { getNativeChatSendShortcutLabel } from '@/lib/keyboard/native-chat-send-shortcut-label'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { ComposerBaseRefPicker } from '../new-workspace/branch-selection/ComposerBaseRefPicker'
import { ComposerBranchToggle } from '../new-workspace/branch-selection/ComposerBranchToggle'
import { shouldShowComposerBaseRefPicker } from '../new-workspace/branch-selection/base-ref-picker-visibility'
import { ComposerAgentPicker } from '../new-workspace/composer/ComposerAgentPicker'
import { NativeChatComposerPrimaryButton } from '../native-chat/composer/controls/NativeChatComposerPrimaryButton'
import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { NativeChatPaneFileDropSurface } from '../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftImage
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type {
  ComposerPageSections,
  NewWorkspaceComposerCardProps
} from '../new-workspace/composer/new-workspace-composer-card-props'
import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'
import { getComposerMemberDraft } from '@/lib/workspace/creation/composer-member-base-branches-draft'
import { linkedReviewNote } from '@/lib/workspace/creation/linked-review-note'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import { useStartPageContactPicker } from './start-page-contact-choices'
import { BotWorkspaceChatRoom } from '../bots/chats/use-bot-chat-composer-room'
import { StartPageNotices } from './StartPageNotices'
import { StartPageOptionsFields } from './StartPageOptionsPanel'
import { StartPageQuickOpen } from './StartPageQuickOpen'
import { MovableElementSlot, useMovableElement } from './MovableElementSlot'
import { hostUpdateTakesSend, StartPageHostUpdateButton } from './StartPageHostUpdateButton'
import { StartPageHostUpdateLine } from './StartPageHostUpdateLine'
import { useSendAfterHostUpdate } from './use-send-after-host-update'
import { StartPageAddButton } from './StartPageAddButton'
import { useStartPageSourceMenu } from './use-start-page-source-menu'
import type { StartPageHostUpdate } from '@/lib/workspace/creation/start-page-host-update'
import './start-page.css'

function createActionLabel(
  createsWorkspace: boolean,
  agent: string | null,
  hasTask: boolean,
  t: Translate
): string {
  if (createsWorkspace) {
    return t('startPage.createWorkspace', 'Create workspace')
  }
  if (agent === null) {
    return t('startPage.openTerminal', 'Open terminal')
  }
  return hasTask
    ? t('startPage.send', 'Send')
    : t('startPage.openAgent', 'Open {{agent}}', { agent: getAgentLabel(agent) })
}

/** Whether the user chose any of the options; what the project or the linked item filled in is not theirs. */
function changesWorkspaceOptions(props: NewWorkspaceComposerCardProps): boolean {
  const { linkedWorkItem, smartNameSelection } = props
  const note = props.note.trim()
  const filledInNote =
    linkedWorkItem?.type === 'pr' || linkedWorkItem?.type === 'mr'
      ? linkedReviewNote(linkedWorkItem.type, linkedWorkItem.number, linkedWorkItem.title).trim()
      : ''
  // The other sources name the branch themselves, and the options leave it out.
  const asksForBranch =
    !props.canReuseSelectedBranch &&
    (!smartNameSelection ||
      smartNameSelection.kind === 'branch' ||
      smartNameSelection.kind === 'jira')
  return Boolean(
    (note && note !== filledInNote) ||
    props.parentWorktreeId ||
    props.sparseSelectedPresetId ||
    (props.setupConfig &&
      props.setupDecision &&
      !props.shouldWaitForSetupCheck &&
      props.setupDecision !== props.defaultSetupDecision) ||
    (asksForBranch && props.branchNameOverride?.trim())
  )
}

function workspaceOptions(props: NewWorkspaceComposerCardProps, startsThread: boolean) {
  const { smartNameSelection } = props
  const choosesBase = shouldShowComposerBaseRefPicker({
    selectedRepoIsGit: props.selectedRepoIsGit,
    branchesEnabled: props.branchesEnabled ?? true,
    // The Branch list closes here, so its mode says nothing about the start.
    smartNameMode: 'smart',
    smartNameSelectionKind: smartNameSelection?.kind ?? null
  })
  // A new branch from a picked one starts there; choosing another start drops the pick.
  const basePicker =
    props.onBaseBranchChange &&
    (choosesBase || (props.canReuseSelectedBranch && !props.reuseSelectedBranch)) ? (
      <ComposerBaseRefPicker
        repoId={props.repoId}
        repo={props.selectedRepo}
        baseBranch={props.baseBranch}
        onBaseBranchChange={props.onBaseBranchChange}
        resetHint={null}
        readOnly={props.selectedRepoRequiresConnection}
        row
      />
    ) : null
  const base = choosesBase && props.onBaseBranchChange ? props.baseBranch : undefined
  return {
    open: !startsThread && props.advancedOpen,
    base,
    changed: Boolean(base) || changesWorkspaceOptions(props),
    basePicker
  }
}

/** Until then, a chat could still turn into a terminal. */
function listsAgents({ agentSurfaceRows }: NewWorkspaceComposerCardProps): boolean {
  const model = agentSurfaceRows?.model
  return model?.state === 'settled' && model.detection.detectedIds !== null
}

/** What the machine's chip shows of its old Orca; the line beside it says it in words. */
function hostUpdateMark(
  update: StartPageHostUpdate | null
): 'failed' | 'blocked' | 'old' | undefined {
  const failed =
    update?.entry?.phase === 'failed' &&
    !update.entry.managedCheckFailed &&
    !update.running &&
    !update.checking
  if (failed) {
    return 'failed'
  }
  return update?.need ? (update.need === 'start' ? 'blocked' : 'old') : undefined
}

/** "What should we work on?": the create form as one prompt box with its choices under it. */
// oxlint-disable-next-line max-lines-per-function, complexity -- lays out the one form; its rows only choose which shared field to draw.
export function StartPageComposer({
  nameRow,
  box,
  projectSection,
  runTargetSection,
  nameSection,
  memberBranchesSection,
  advancedSection,
  startsThread,
  threadListOnly,
  starting,
  uploading,
  showsName,
  source,
  placement,
  contacts,
  contact,
  prompt,
  task,
  quickOpen,
  command,
  modelPill,
  readWorkspaceChoices,
  hostUpdate: pickedHostUpdate = null,
  draftScopeKey,
  host,
  projectErrorId,
  onAddProject,
  disabledReason,
  ...props
}: NewWorkspaceComposerCardProps &
  StartPageComposerProps &
  ComposerPageSections): React.JSX.Element {
  const t = useTranslate()
  const disabledReasonId = useId()
  const { quickAgent, createDisabled, creating, onCreate, smartNameSelection } = props
  const { worktreeId, botMentionHostId = null } = task
  const submitting = creating || starting
  const busy = submitting || uploading
  // One that is not listed yet still gets a box, so what was written to it shows.
  const taskAgent = contact ? (contact.agent ?? quickAgent ?? 'claude') : quickAgent
  const shortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const submitLabel = taskAgent
    ? getNativeChatSendShortcutLabel(shortcut)
    : command
      ? '↵'
      : `${getScreenSubmitModifierLabel()}↵`
  const namesCreate = !startsThread && !threadListOnly
  const action =
    contact && !task.hasTask
      ? t('startPage.openAgent', 'Open {{agent}}', { agent: contact.name })
      : createActionLabel(namesCreate, taskAgent, task.hasTask, t)
  const projectCount = props.projectChips?.ranked.length || (props.projectOptions?.length ?? 0)
  const { choices: contactChoices, picture } = useStartPageContactPicker({
    contacts,
    contact,
    draftScopeKey,
    noProject: props.noProject,
    projectCount: Math.min(projectCount, projectShortcutLimit(props.projectChips?.followSidebar)),
    disabled: busy || Boolean(disabledReason || props.projectLocked)
  })
  const pickAgent = useLatestHandler((...pick: Parameters<typeof props.onQuickAgentChange>) => {
    contacts.onPick(null)
    props.onQuickAgentChange(...pick)
  })
  const create = useLatestHandler(onCreate)
  const send = useLatestHandler(
    (
      text: string,
      images: readonly NativeChatComposerDraftImage[],
      submitted: NativeChatComposerDraft
    ): boolean => {
      // Its own files have just arrived, so an upload does not stop it.
      if (!createDisabled && !submitting) {
        // The create reads the task from the form, so it has to be there first.
        flushSync(() => prompt.onChange(text, images, submitted))
        void create()
      }
      // The box keeps it until the page closes, in case the create fails.
      return false
    }
  )
  const submit = useLatestHandler(() => {
    if (createDisabled || busy) {
      return
    }
    const { current } = task.box
    if (current?.submit) {
      current.submit()
    } else {
      void create()
    }
  })
  const [stepEffortRef] = useState(() => createRef<StepEffort>())
  // A bot or group starts on its own machine, whatever the project's is.
  const hostUpdate = contact ? null : pickedHostUpdate
  const afterUpdate = useSendAfterHostUpdate({
    update: hostUpdate,
    hostId: task.hostId,
    draftScopeKey,
    readDestination: () =>
      JSON.stringify([
        props.noProject?.selected ? null : props.repoId,
        startsThread ? (props.noProject?.selected ? null : (worktreeId ?? null)) : 'new',
        quickAgent,
        props.agentPickerDraft,
        contacts.pickedKey,
        command?.value,
        startsThread
          ? null
          : [
              props.selectedProjectId,
              getComposerMemberDraft(
                draftScopeKey,
                props.selectedProjectId ?? props.selectedRepoProjectId
              ),
              props.selectedProjectHostSetupId,
              readWorkspaceChoices?.(),
              props.name,
              props.baseBranch,
              smartNameSelection,
              props.setupAgentStartupPolicy
            ]
      ]),
    canSend: !createDisabled && !busy && (quickAgent === null || listsAgents(props)),
    send: submit
  })
  const waitsForUpdate = afterUpdate.waitingFor !== null
  const pickerElement = useMovableElement()
  const agentPicker = <MovableElementSlot element={pickerElement} />
  const agentPickerContent = createPortal(
    <div
      // As a block the picker's inline button would hang on a text baseline.
      className="flex min-w-0 items-center text-chat-foreground-faint [&>div]:flex [&>div]:min-w-0"
      data-contextual-tour-target="workspace-creation-agent"
    >
      <ComposerAgentPicker
        {...props}
        onPicked={focusOpenStartPage}
        chip
        disabled={uploading}
        modelPill={modelPill}
        stepEffortRef={stepEffortRef}
        onQuickAgentChange={pickAgent}
        contacts={contactChoices}
        contact={picture}
      />
    </div>,
    pickerElement
  )
  const canFindSources =
    source !== null && smartNameSelection === null && !props.selectedRepoRequiresConnection
  const sources = useStartPageSourceMenu({
    card: props,
    source: canFindSources ? source : null,
    onCleared: source?.onCleared,
    taskBox: task.box,
    box,
    hasTaskBox: taskAgent !== null
  })
  const describedBy = disabledReason ? disabledReasonId : undefined
  const sendsAfterUpdate =
    waitsForUpdate || (hostUpdate !== null && hostUpdateTakesSend(hostUpdate))
  const primary = sendsAfterUpdate ? (
    <StartPageHostUpdateButton
      update={hostUpdate}
      waits={waitsForUpdate}
      hasTask={task.hasTask}
      onUpdate={afterUpdate.updateAndSend}
    />
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events, so the wrapper carries the hover. */}
        <span className="flex h-8 items-center">
          <NativeChatComposerPrimaryButton
            aria-label={action}
            aria-describedby={describedBy}
            disabled={createDisabled || busy}
            onClick={submit}
          >
            {busy ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <ArrowUp className="size-4" />
            )}
          </NativeChatComposerPrimaryButton>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {`${action} (${submitLabel})`}
      </TooltipContent>
    </Tooltip>
  )
  const { basePicker, ...options } = workspaceOptions(props, startsThread)
  const form = (
    // The card around this refuses dropped files; the task box takes them.
    <NativeChatPaneFileDropSurface className="relative flex min-w-0 flex-col gap-2">
      <h1
        className={cn(
          'text-center text-2xl leading-tight font-semibold tracking-tight text-balance text-foreground transition-[opacity,translate] duration-150 motion-reduce:transition-opacity md:text-[1.75rem]',
          // Without the project row, the dictation pill rises past pb-7; lift the headline clear of it.
          contact || props.projectLocked ? 'pb-7 [[data-dictation-open]_&]:-translate-y-6' : 'pb-8',
          // A one-line menu would cut the headline in half.
          source?.menu && 'opacity-0'
        )}
      >
        {contact
          ? t('startPage.chatWith', 'Chat with {{name}}', { name: contact.name })
          : t('startPage.title', 'What should we work on?')}
      </h1>
      {contact || props.projectLocked ? null : projectSection}
      <div
        ref={box}
        data-start-page-box=""
        data-native-chat-notes-root=""
        onKeyDownCapture={sources.onKeyDownCapture}
        className="@container rounded-xl border border-chat-composer-border bg-chat-composer-surface shadow-xs"
      >
        {agentPickerContent}
        {showsName ? (
          <div
            ref={nameRow}
            data-start-page-name=""
            className="group/name flex min-h-9.25 flex-wrap items-start gap-x-2 border-b border-chat-composer-border pr-1.5 pl-1 *:min-h-9 @lg:flex-nowrap"
          >
            <div
              className={cn(
                'flex min-w-0 flex-1 flex-col justify-center',
                smartNameSelection && props.canReuseSelectedBranch && '@lg:flex-initial'
              )}
            >
              {nameSection}
            </div>
            {props.canReuseSelectedBranch ? (
              <div className="order-last flex min-w-0 basis-full items-center gap-2 pl-2.5 @lg:order-none @lg:flex-1 @lg:basis-0 @lg:pl-0">
                <ComposerBranchToggle
                  existingBranchName={props.reuseEligibleBranch ?? smartNameSelection?.label}
                  reuseSelectedBranch={props.reuseSelectedBranch}
                  onReuseSelectedBranchChange={props.onReuseSelectedBranchChange}
                  branchNameOverride={props.branchNameOverride}
                  onBranchNameOverrideChange={props.onBranchNameOverrideChange}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {taskAgent !== null ? (
          <BotWorkspaceChatRoom workspaceId={worktreeId} hostId={botMentionHostId} sessionId={null}>
            {task.render({
              disabled: createDisabled || submitting,
              agent: taskAgent,
              contactName: contact?.name,
              worktreeId,
              skillHostId: task.skillHostId,
              skillRepoId: task.skillRepoId,
              hostId: task.hostId,
              holdsFiles: task.holdsFiles,
              handle: task.box,
              agentPicker,
              stepEffortRef,
              attach: sources.attach,
              findsSources: canFindSources,
              linkedSource: source?.inTask ?? null,
              onUnlinkSource: sources.unlink,
              onCaret: sources.onCaret,
              primary,
              onUploadingChange: task.onUploadingChange,
              onUploadFailed: task.onUploadFailed,
              onSend: send
            })}
          </BotWorkspaceChatRoom>
        ) : (
          <div className="p-1.5">
            {command ? (
              <label className="flex items-center gap-2 px-2 pt-1 pb-2 font-mono text-xs leading-5">
                <span aria-hidden="true">$</span>
                <Input
                  data-start-page-command=""
                  variant="code"
                  surface="inline"
                  aria-label={t('startPage.command', 'Command to run')}
                  placeholder={t('startPage.commandPlaceholder', 'Command to run (optional)')}
                  value={command.value}
                  onChange={(event) => command.onChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      !event.defaultPrevented &&
                      !event.shiftKey &&
                      !event.repeat &&
                      !isImeOwnedKeyboardEvent(event) &&
                      !createDisabled
                    ) {
                      event.preventDefault()
                      event.stopPropagation()
                      submit()
                    }
                  }}
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </label>
            ) : null}
            <div className="flex items-center justify-end gap-2">
              {canFindSources ? (
                <span className="mr-auto">
                  <StartPageAddButton
                    label={t('startPage.fromSource', 'From an issue, PR or branch')}
                    open={source?.menu?.kind === 'add'}
                    onClick={() => sources.toggleAdd(null)}
                  />
                </span>
              ) : null}
              {agentPicker}
              {primary}
            </div>
          </div>
        )}
      </div>
      {sources.menu}
      <div className="@container mt-2 flex items-start gap-2">
        {/* Apart on one row; a line that does not fit goes under the chips, level with the first. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1 pl-2">
          <div
            data-start-page-chips=""
            data-host-update={hostUpdateMark(hostUpdate)}
            className="flex min-w-0 flex-wrap items-center gap-1"
          >
            {contact ? null : props.projectLocked ? projectSection : runTargetSection}
            {contact
              ? null
              : placement?.({
                  ...options,
                  onToggle: props.onToggleAdvanced,
                  changed: options.changed || disabledReason !== undefined,
                  onSubmit: createDisabled || busy ? null : submit,
                  content: (
                    <StartPageOptionsFields
                      name={props.name}
                      onNameValueChange={props.onNameValueChange}
                      basePicker={basePicker}
                    >
                      {advancedSection}
                    </StartPageOptionsFields>
                  )
                })}
          </div>
          <StartPageHostUpdateLine
            update={hostUpdate}
            waitingFor={afterUpdate.waitingFor}
            onCancelSend={afterUpdate.cancel}
            onManageHosts={props.onManageHosts}
          />
        </div>
        {!quickOpen ? null : (
          <StartPageQuickOpen {...quickOpen} disabled={quickOpen.disabled || busy} />
        )}
      </div>
      <StartPageNotices
        {...props}
        contact={contact}
        startsThread={startsThread}
        host={host}
        projectErrorId={projectErrorId}
        onAddProject={onAddProject}
        disabledReason={disabledReason}
        disabledReasonId={disabledReasonId}
      />
      {startsThread ? null : memberBranchesSection}
    </NativeChatPaneFileDropSurface>
  )
  return (
    <div className="contents" {...afterUpdate.cancelOnChange}>
      {form}
    </div>
  )
}
