import { useId, useMemo, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, FolderCog, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { ComposerBaseRefPicker } from '../new-workspace/branch-selection/ComposerBaseRefPicker'
import { ComposerBranchToggle } from '../new-workspace/branch-selection/ComposerBranchToggle'
import { shouldShowComposerBaseRefPicker } from '../new-workspace/branch-selection/base-ref-picker-visibility'
import {
  PROPERTY_KEY_CLASS,
  PROPERTY_ROW_CLASS
} from '../new-workspace/composer/composer-property-row-classes'
import { ComposerAgentPicker } from '../new-workspace/composer/ComposerAgentPicker'
import { NativeChatComposerPrimaryButton } from '../native-chat/composer/controls/NativeChatComposerPrimaryButton'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import type { StartPageComposerProps } from './start-page-composer-props'
import { focusOpenStartPage, nameInputOf } from './start-page-focus'
import { ContactPicture, useStartPageContactChoices } from './start-page-contact-choices'
import { StartPageNotices, type StartPageHost } from './StartPageNotices'
import { StartPageSourceButton } from './StartPageSourceButton'
import { cancelledSourceText, isSourceTrigger } from './start-page-source-keys'
import './start-page.css'

function createActionLabel(
  createsWorkspace: boolean,
  agent: TuiAgent | null,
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
  const basePicker = (chip: boolean): ReactNode =>
    props.onBaseBranchChange &&
    (choosesBase || (!chip && props.canReuseSelectedBranch && !props.reuseSelectedBranch)) ? (
      <ComposerBaseRefPicker
        repoId={props.repoId}
        baseBranch={props.baseBranch}
        onBaseBranchChange={props.onBaseBranchChange}
        resetHint={null}
        readOnly={props.selectedRepoRequiresConnection}
        chip={chip}
      />
    ) : null
  const panelOpen = !startsThread && props.advancedOpen
  const panelBase = panelOpen ? basePicker(false) : null
  // Nothing chosen in the closed panel is sent unseen.
  const hasHiddenOptions = Boolean(
    props.note.trim() ||
    props.parentWorktreeId ||
    props.sparseSelectedPresetId ||
    props.setupDecision ||
    (!props.canReuseSelectedBranch && props.branchNameOverride?.trim())
  )
  return { panelOpen, panelBase, basePicker, hasHiddenOptions }
}

/** "What should we work on?": the create form as one prompt box with its choices under it. */
export function StartPageComposer({
  nameRow,
  box,
  projectSection,
  nameSection,
  memberBranchesSection,
  advancedSection,
  startsThread,
  fullPage,
  starting,
  showsName,
  source,
  placement,
  contacts,
  contact,
  prompt,
  task,
  command,
  modelPill,
  host,
  projectErrorId,
  disabledReason,
  ...props
}: NewWorkspaceComposerCardProps &
  StartPageComposerProps & {
    nameRow: RefObject<HTMLDivElement | null>
    box: RefObject<HTMLDivElement | null>
    projectSection: ReactNode
    nameSection: ReactNode
    memberBranchesSection: ReactNode
    advancedSection: ReactNode
    host: StartPageHost
    projectErrorId: string
    disabledReason: string | undefined
  }): React.JSX.Element {
  const t = useTranslate()
  const disabledReasonId = useId()
  const { quickAgent, createDisabled, creating, onCreate, smartNameSelection } = props
  const busy = creating || starting
  // One that is not listed yet still gets a box, so what was written to it shows.
  const taskAgent = contact ? (contact.agent ?? quickAgent ?? 'claude') : quickAgent
  const namesCreate = !startsThread && !fullPage
  const action =
    contact && !task.hasTask
      ? t('startPage.openAgent', 'Open {{agent}}', { agent: contact.name })
      : createActionLabel(namesCreate, taskAgent, task.hasTask, t)
  const contactChoices = useStartPageContactChoices(contacts)
  const create = useLatestHandler(onCreate)
  const send = useLatestHandler(
    (text: string, images: readonly NativeChatComposerDraftImage[]): boolean => {
      if (!createDisabled && !busy) {
        // The create reads the task from the form, so it has to be there first.
        flushSync(() => prompt.onChange(text, images))
        void create()
      }
      // The box keeps it until the page closes, in case the create fails.
      return false
    }
  )
  const submit = useLatestHandler(() => {
    const { current } = task.box
    if (current?.submit) {
      current.submit()
    } else {
      void create()
    }
  })
  const agentPicker = (
    <div
      // As a block the picker's inline button would hang on a text baseline.
      className="flex min-w-0 items-center text-chat-foreground-faint [&>div]:flex [&>div]:min-w-0"
      data-contextual-tour-target="workspace-creation-agent"
    >
      <ComposerAgentPicker
        {...props}
        onCreate={submit}
        onPicked={focusOpenStartPage}
        inline="chip"
        modelPill={modelPill}
        onQuickAgentChange={(...pick) => {
          contacts.onPick(null)
          props.onQuickAgentChange(...pick)
        }}
        contacts={contactChoices}
        contact={
          contact
            ? {
                name: contact.name,
                picture: (
                  <ContactPicture
                    contact={contacts.list.find(({ key }) => key === contacts.pickedKey)}
                  />
                )
              }
            : undefined
        }
      />
    </div>
  )
  const browse = useLatestHandler((typed: boolean): void => {
    // Mounted before the next key, which belongs to the search already.
    flushSync(() => source?.browse(typed))
    nameInputOf(nameRow.current)?.focus()
  })
  const canBrowse = source !== null && !source.linked && !props.selectedRepoRequiresConnection
  const isGit = props.selectedRepoIsGit
  const sourceButton = useMemo(
    () =>
      canBrowse ? <StartPageSourceButton isGit={isGit} onClick={() => browse(false)} /> : null,
    [browse, canBrowse, isGit]
  )
  const describedBy = disabledReason ? disabledReasonId : undefined
  const primary = (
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
        {`${action} (${getScreenSubmitModifierLabel()}↵)`}
      </TooltipContent>
    </Tooltip>
  )
  const { panelOpen, panelBase, basePicker, hasHiddenOptions } = workspaceOptions(
    props,
    startsThread
  )
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h1 className="pb-3 text-center text-xl font-semibold tracking-tight text-foreground">
        {contact
          ? t('startPage.chatWith', 'Chat with {{name}}', { name: contact.name })
          : t('startPage.title', 'What should we work on?')}
      </h1>
      <div
        ref={box}
        data-start-page-box=""
        onFocusCapture={({ target }) => {
          // Back in the task without a pick: an empty search has nothing to stay for.
          if (props.name === '' && target.closest('[data-native-chat-prompt-editor]')) {
            source?.cancel?.()
          }
        }}
        onKeyDownCapture={(event) => {
          if (canBrowse && isSourceTrigger(event)) {
            event.preventDefault()
            event.stopPropagation()
            browse(true)
          }
        }}
        className="@container rounded-xl border border-chat-composer-border bg-chat-composer-surface shadow-xs"
      >
        {showsName ? (
          <div
            ref={nameRow}
            data-start-page-name=""
            onKeyDownCapture={(event) => {
              const text = source?.cancel ? cancelledSourceText(event) : null
              if (text !== null) {
                event.preventDefault()
                event.stopPropagation()
                source?.cancel?.(text)
              }
            }}
            className="group/name flex has-data-source-panel-open:hidden min-h-9.25 flex-wrap items-start gap-x-2 border-b border-chat-composer-border pr-1.5 pl-1 *:min-h-9 @lg:flex-nowrap"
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
          task.render({
            agent: taskAgent,
            contactName: contact?.name,
            worktreeId: task.worktreeId,
            hostId: task.holdsFiles ? 'local' : props.selectedRepoExecutionHostId,
            holdsFiles: task.holdsFiles,
            handle: task.box,
            agentPicker,
            source: sourceButton,
            primary,
            onSend: send
          })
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
              {sourceButton ? <span className="mr-auto">{sourceButton}</span> : null}
              {agentPicker}
              {primary}
            </div>
          </div>
        )}
      </div>
      <div className="@container">
        <div data-start-page-chips="" className="flex min-w-0 flex-wrap items-center gap-1 pl-2">
          {contact ? null : projectSection}
          {contact ? null : placement}
          {!startsThread && !panelOpen && props.baseBranch ? basePicker(true) : null}
          {!startsThread && !panelOpen && hasHiddenOptions ? (
            <Button
              type="button"
              variant="choice-chip"
              size="xs"
              aria-expanded={false}
              onClick={props.onToggleAdvanced}
            >
              <FolderCog className="size-3.5" />
              {t('startPage.options', 'Options')}
            </Button>
          ) : null}
        </div>
      </div>
      <StartPageNotices
        {...props}
        contact={contact}
        startsThread={startsThread}
        host={host}
        projectErrorId={projectErrorId}
        disabledReason={disabledReason}
        disabledReasonId={disabledReasonId}
      />
      {startsThread ? null : memberBranchesSection}
      {startsThread ? null : (
        <div
          data-start-page-options=""
          className={cn(panelOpen && 'rounded-xl border border-border px-3.5')}
        >
          {panelOpen ? (
            <div className="@container">
              <div className="flex h-9 items-center justify-between border-b border-border text-xs font-medium">
                {t('startPage.options', 'Options')}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="-mr-1.5"
                  aria-label={t('startPage.closeOptions', 'Close options')}
                  onClick={() => {
                    props.onToggleAdvanced()
                    focusOpenStartPage()
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              {panelBase ? (
                <div className={PROPERTY_ROW_CLASS}>
                  <span className={PROPERTY_KEY_CLASS}>
                    {t('startPage.startFrom', 'Start from')}
                  </span>
                  {panelBase}
                </div>
              ) : null}
            </div>
          ) : null}
          {advancedSection}
        </div>
      )}
    </div>
  )
}
