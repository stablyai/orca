import { useId, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, LoaderCircle, SlidersHorizontal } from 'lucide-react'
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
import { ComposerAgentPicker } from '../new-workspace/composer/ComposerAgentPicker'
import { NativeChatComposerPrimaryButton } from '../native-chat/composer/controls/NativeChatComposerPrimaryButton'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import type { StartPageComposerProps } from './start-page-composer-props'
import { focusOpenStartPage } from './start-page-focus'
import { StartPageNotices, type StartPageHost } from './StartPageNotices'
import './start-page.css'

function createActionLabel(
  startsThread: boolean,
  agent: TuiAgent | null,
  hasTask: boolean,
  t: Translate
): string {
  if (!startsThread) {
    return t('startPage.createWorkspace', 'Create workspace')
  }
  if (agent === null) {
    return t('startPage.openTerminal', 'Open terminal')
  }
  return hasTask
    ? t('startPage.send', 'Send')
    : t('startPage.openAgent', 'Open {{agent}}', { agent: getAgentLabel(agent) })
}

/** "What should we work on?": the create form as one prompt box with its choices under it. */
export function StartPageComposer({
  nameRow,
  projectSection,
  nameSection,
  memberBranchesSection,
  advancedSection,
  startsThread,
  starting,
  placement,
  prompt,
  task,
  command,
  host,
  projectErrorId,
  disabledReason,
  ...props
}: NewWorkspaceComposerCardProps &
  StartPageComposerProps & {
    nameRow: RefObject<HTMLDivElement | null>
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
  const action = createActionLabel(startsThread, quickAgent, task.hasTask, t)
  const create = useLatestHandler(onCreate)
  const send = useLatestHandler((text: string): boolean => {
    if (!createDisabled && !busy) {
      // The create reads the task from the form, so it has to be there first.
      flushSync(() => prompt.onChange(text))
      void create()
    }
    // The box keeps it until the page closes, in case the create fails.
    return false
  })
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
      className="flex max-w-[45cqw] min-w-0 items-center [&>div]:flex [&>div]:min-w-0"
      data-contextual-tour-target="workspace-creation-agent"
    >
      <ComposerAgentPicker
        {...props}
        onCreate={submit}
        onPicked={focusOpenStartPage}
        inline="chip"
      />
    </div>
  )
  const describedBy = disabledReason ? disabledReasonId : undefined
  // One button for each mode, whatever is typed, so nothing beside it moves.
  const button =
    startsThread && quickAgent !== null ? (
      <NativeChatComposerPrimaryButton
        aria-label={action}
        aria-describedby={describedBy}
        disabled={createDisabled || busy}
        onClick={submit}
      >
        {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
      </NativeChatComposerPrimaryButton>
    ) : (
      <Button
        type="button"
        variant="composer-primary"
        size="pill"
        aria-label={action}
        aria-describedby={describedBy}
        disabled={createDisabled || busy}
        onClick={submit}
        // In a narrow split it is the chat's round Send, which leaves the row its room.
        className="@max-[26rem]:size-8"
      >
        {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
        <span className="@max-[26rem]:hidden">{action}</span>
        {busy ? null : <ArrowUp className="hidden size-4 @max-[26rem]:block" />}
      </Button>
    )
  const primary = (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events, so the wrapper carries the hover. */}
        <span className="flex h-8 items-center">{button}</span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {`${action} (${getScreenSubmitModifierLabel()}↵)`}
      </TooltipContent>
    </Tooltip>
  )
  const showsBase =
    !startsThread &&
    Boolean(props.onBaseBranchChange) &&
    // A new branch from a picked one starts there; choosing another start drops the pick.
    ((props.canReuseSelectedBranch && !props.reuseSelectedBranch) ||
      shouldShowComposerBaseRefPicker({
        selectedRepoIsGit: props.selectedRepoIsGit,
        branchesEnabled: props.branchesEnabled ?? true,
        // The Branch list closes here, and the chip is all that names the start then.
        smartNameMode: 'smart',
        smartNameSelectionKind: smartNameSelection?.kind ?? null
      }))
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h1 className="pb-3 text-center text-xl font-semibold tracking-tight text-foreground">
        {t('startPage.title', 'What should we work on?')}
      </h1>
      <div
        data-start-page-box=""
        className="@container rounded-xl border border-chat-composer-border bg-chat-composer-surface shadow-xs"
      >
        {startsThread ? null : (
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
        )}
        {quickAgent !== null ? (
          task.render({
            agent: quickAgent,
            worktreeId: task.worktreeId,
            handle: task.box,
            agentPicker,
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
              {agentPicker}
              {primary}
            </div>
          </div>
        )}
      </div>
      <div data-start-page-chips="" className="flex min-w-0 flex-wrap items-center gap-1 pl-2">
        {projectSection}
        {placement}
        {showsBase && props.onBaseBranchChange ? (
          <ComposerBaseRefPicker
            repoId={props.repoId}
            baseBranch={props.baseBranch}
            onBaseBranchChange={props.onBaseBranchChange}
            resetHint={props.startFromResetHint}
            readOnly={props.selectedRepoRequiresConnection}
            chip
          />
        ) : null}
        {startsThread ? null : (
          <Button
            type="button"
            variant="choice-chip"
            size="xs"
            aria-expanded={props.advancedOpen}
            onClick={props.onToggleAdvanced}
          >
            <SlidersHorizontal className="size-3.5" />
            {t('startPage.options', 'Options')}
          </Button>
        )}
      </div>
      <StartPageNotices
        {...props}
        startsThread={startsThread}
        host={host}
        projectErrorId={projectErrorId}
        disabledReason={disabledReason}
        disabledReasonId={disabledReasonId}
      />
      {startsThread ? null : memberBranchesSection}
      {startsThread ? null : (
        <div className={cn(props.advancedOpen && 'rounded-xl border border-border px-3.5')}>
          {advancedSection}
        </div>
      )}
    </div>
  )
}
