import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '#shared/native-chat/transcript/turns/native-chat-background-task-run'
import { sayBackgroundTaskTranslated } from '@/lib/agent-status/presentation/background-task-words-text'
import { NativeChatLiveSweep } from '../../conversation/turns/NativeChatLiveClock'
import { NativeChatEventRow } from '../../messages/events/NativeChatEventRow'
import { SubagentElapsed } from '../../subagents/NativeChatSubagentRun'
import { NativeChatBackgroundCommandRun } from './NativeChatBackgroundCommandRun'

/** One background task. A command reads as the tool runs around it; any other task in words, like a
 *  subagent's row: its name, its state unless it finished well, then its time. */
export function NativeChatBackgroundTaskRun({
  block,
  countsTime = true
}: {
  block: NativeChatBackgroundTaskBlock
  /** False where the block is read once: a running time would count on past the task's end. */
  countsTime?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // The sayer reads translate(); key the row on `t` so its words follow the UI language.
  const row = recomputeOn([t], () =>
    nativeChatBackgroundTaskRun(block, sayBackgroundTaskTranslated, t)
  )
  if (row.kind === 'command') {
    return <NativeChatBackgroundCommandRun block={block} row={row} countsTime={countsTime} />
  }
  const failed = row.dotState === 'failed'
  const working = row.dotState === 'working'
  const stateWords = working
    ? t('components.native-chat.eventRow.running', 'Running')
    : failed
      ? t('components.native-chat.eventRow.failed', 'Failed')
      : row.dotState === 'done'
        ? null
        : row.stateWords
  const facts = [row.tokens, row.duration].filter(Boolean).join(' · ')
  return (
    <div className="min-w-0 font-sans text-sm leading-relaxed text-chat-foreground-faint">
      <NativeChatEventRow>
        <span
          title={row.label}
          className={cn(
            'truncate',
            working ? 'relative text-muted-foreground' : 'text-chat-foreground'
          )}
        >
          {row.label}
          {working ? <NativeChatLiveSweep words={row.label} /> : null}
        </span>
        {stateWords === null ? null : (
          <span className={cn('ml-1 shrink-0 tabular-nums', failed && 'text-destructive')}>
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
          <span
            className={cn(
              'hidden shrink-0 tabular-nums @xs/event-row:inline',
              stateWords === null && 'ml-1'
            )}
          >
            {working ? `· ${facts}` : facts}
          </span>
        ) : null}
      </NativeChatEventRow>
      {row.sentence === null ? null : (
        <p className={cn('text-xs [overflow-wrap:anywhere]', failed && 'text-destructive')}>
          {row.sentence}
        </p>
      )}
      {row.output === null ? null : (
        <p className="mt-0.5 truncate font-mono text-xs">{row.output}</p>
      )}
    </div>
  )
}
