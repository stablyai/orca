import { useContext } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '#shared/native-chat/transcript/turns/native-chat-background-task-run'
import {
  nativeChatLooksLikeCommand,
  nativeChatTidyCommand
} from '#shared/native-chat/tools/native-chat-tidy-command'
import { sayBackgroundTaskTranslated } from '@/lib/agent-status/presentation/background-task-words-text'
import { NativeChatLiveSweep } from '../../conversation/turns/NativeChatLiveClock'
import { NativeChatEventRow } from '../../messages/events/NativeChatEventRow'
import { SubagentElapsed } from '../../subagents/NativeChatSubagentRun'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { NativeChatToolRunIcon } from '../lines/NativeChatToolIcon'
import {
  NativeChatBackgroundCommandDetails,
  NativeChatBackgroundCommandOutput
} from './NativeChatBackgroundCommandDetails'

/** One background task in words: its name, its state unless it finished well, then its time.
 *  A command looks like other command rows and opens to what it ran; the rest read like a subagent. */
export function NativeChatBackgroundTaskRun({
  block,
  showsCommand = true,
  countsTime = true
}: {
  block: NativeChatBackgroundTaskBlock
  /** False where the command is already shown above the row: output then reads open, without a disclosure. */
  showsCommand?: boolean
  /** False where the block is read once: a running time would count on past the task's end. */
  countsTime?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // The sayer reads translate(); key the row on `t` so its words follow the UI language.
  const row = recomputeOn([t], () =>
    nativeChatBackgroundTaskRun(block, sayBackgroundTaskTranslated, t)
  )
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const { dotState, exitCode, commandOutput } = row
  const failed = dotState === 'failed'
  const working = dotState === 'working'
  const opens = row.kind === 'command' && showsCommand
  // The row names what ran; the `cd … &&` and env setup stay in the tooltip and the open details.
  const name =
    row.kind === 'command' && nativeChatLooksLikeCommand(row.label)
      ? nativeChatTidyCommand(row.label)
      : row.label
  const exitWords =
    exitCode === null
      ? null
      : t('components.native-chat.tool.exitCode', 'exit {{value0}}', { value0: exitCode })
  const badExit = exitCode !== null && exitCode !== 0
  const stateWords = working
    ? t('components.native-chat.eventRow.running', 'Running')
    : badExit
      ? exitWords
      : failed
        ? t('components.native-chat.eventRow.failed', 'Failed')
        : dotState === 'done'
          ? opens
            ? null
            : exitWords
          : row.stateWords
  // A finished command's outcome waits with its log; a failure keeps its reason on the row.
  const settledOutcome = opens && !failed && !badExit ? (exitWords ?? row.sentence) : null
  const facts = [row.tokens, row.duration].filter(Boolean).join(' · ')
  return (
    <div className="min-w-0 font-sans text-sm leading-relaxed text-chat-foreground-faint">
      <NativeChatEventRow
        icon={opens ? <NativeChatToolRunIcon iconName="square-terminal" /> : undefined}
        label={[name, stateWords ?? exitWords ?? row.stateWords, facts].filter(Boolean).join(', ')}
        cutTitle={row.label}
        disclosureKey={`background-task:${block.taskId}`}
        chevronInline
        chevronAtRest={working}
        clampDetails={false}
        onOpenChange={(open) => {
          // Opening tall details while following the end would push the clicked row away.
          if (open) {
            transcriptScroll?.readerLeavesEnd()
          }
        }}
        details={
          opens ? (
            <NativeChatBackgroundCommandDetails
              block={block}
              label={row.label}
              output={commandOutput}
              sentence={settledOutcome}
              outputFile={row.output}
              failed={failed}
            />
          ) : null
        }
      >
        <span
          // An opening row's button carries the whole name instead.
          title={opens ? undefined : row.label}
          className={cn(
            'truncate',
            working
              ? 'relative text-muted-foreground'
              : opens
                ? 'transition-colors group-hover/event-row:text-chat-foreground'
                : 'text-chat-foreground'
          )}
        >
          {name}
          {working ? <NativeChatLiveSweep words={name} /> : null}
        </span>
        {stateWords === null ? null : (
          <span
            className={cn('ml-1 shrink-0 tabular-nums', (failed || badExit) && 'text-destructive')}
          >
            {stateWords}
          </span>
        )}
        {/* A narrow pane drops the time; the state is the news. */}
        {working && countsTime && block.startedAt !== undefined ? (
          <span className="hidden shrink-0 tabular-nums @xs/event-row:inline">
            <SubagentElapsed startedAt={block.startedAt} settledAt={null} counting />
          </span>
        ) : null}
        {facts ? (
          <span className="hidden shrink-0 tabular-nums @xs/event-row:inline">{`· ${facts}`}</span>
        ) : null}
      </NativeChatEventRow>
      {/* A sentence that only says how the command exited repeats the exit code beside it. */}
      {row.sentence === null || exitCode !== null || settledOutcome !== null ? null : (
        <p
          className={cn(
            'text-xs [overflow-wrap:anywhere]',
            opens && 'pl-6',
            failed && 'text-destructive'
          )}
        >
          {row.sentence}
        </p>
      )}
      {opens || commandOutput === null ? null : (
        <div className="mt-1 rounded-[10px] bg-foreground/[0.035] px-2 py-1.5 dark:bg-foreground/[0.045]">
          <NativeChatBackgroundCommandOutput output={commandOutput} failed={failed} />
        </div>
      )}
      {opens || row.output === null ? null : (
        <p className="mt-0.5 truncate font-mono text-xs">{row.output}</p>
      )}
    </div>
  )
}
