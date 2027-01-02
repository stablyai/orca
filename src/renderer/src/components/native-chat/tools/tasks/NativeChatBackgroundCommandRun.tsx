import { useContext, useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { nativeChatBackgroundTaskRun } from '#shared/native-chat/transcript/turns/native-chat-background-task-run'
import {
  nativeChatLooksLikeCommand,
  nativeChatTidyCommand
} from '#shared/native-chat/tools/native-chat-tidy-command'
import { truncateToolDetail } from '#shared/native-chat/tools/native-chat-tool-summary'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatEventDetails } from '../../messages/events/NativeChatEventRow'
import { SubagentElapsed } from '../../subagents/NativeChatSubagentRun'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import {
  NativeChatRunHeaderButton,
  NativeChatRunHeaderCheck,
  NativeChatRunHeaderWords
} from '../runs/NativeChatRunHeader'
import { NativeChatToolRunCallCounts } from '../runs/NativeChatToolRunCallCounts'
import { NativeChatToolRunWindowContext } from '../runs/native-chat-tool-run-window-context'
import { NativeChatBackgroundCommandDetails } from './NativeChatBackgroundCommandDetails'

/** A background command, drawn as the tool run of one command it is. Opens to what it ran and reported. */
export function NativeChatBackgroundCommandRun({
  block,
  row,
  countsTime
}: {
  block: NativeChatBackgroundTaskBlock
  row: ReturnType<typeof nativeChatBackgroundTaskRun>
  countsTime: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const disclosure = useNativeChatDisclosure(`background-task:${block.taskId}`, false)
  // Find reads drawn text, so a search draws the details too.
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const detailsId = useId()
  const open = disclosure.open || findActive
  const { dotState, exitCode } = row
  const working = dotState === 'working'
  const failed = dotState === 'failed' || (exitCode !== null && exitCode !== 0)
  const interrupted = dotState === 'idle'
  const succeeded = dotState === 'done' && !failed
  // The row names what ran; the `cd … &&` and env setup stay in the tooltip and the open details.
  const name = nativeChatLooksLikeCommand(row.label) ? nativeChatTidyCommand(row.label) : row.label
  const exitWords =
    exitCode === null
      ? null
      : t('components.native-chat.tool.exitCode', 'exit {{value0}}', { value0: exitCode })
  const spokenState = working
    ? t('components.native-chat.eventRow.running', 'Running')
    : (exitWords ??
      (failed ? t('components.native-chat.eventRow.failed', 'Failed') : row.stateWords))
  const facts = [row.tokens, row.duration].filter(Boolean).join(' · ')
  return (
    <div className="@container/event-row min-w-0 font-sans text-sm leading-relaxed text-chat-foreground-faint">
      <NativeChatRunHeaderButton
        iconName="square-terminal"
        className="w-full"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        aria-label={[name, spokenState, facts].filter(Boolean).join(', ')}
        title={truncateToolDetail(row.label)}
        onClick={() => {
          // Opening tall details while following the end would push the clicked row away.
          if (!open) {
            transcriptScroll?.readerLeavesEnd()
          }
          disclosure.setOpen(!disclosure.open)
        }}
      >
        <NativeChatRunHeaderWords words={name} running={working} dir="auto" className="truncate" />
        <NativeChatToolRunCallCounts failed={failed ? 1 : 0} interrupted={interrupted ? 1 : 0} />
        {succeeded ? <NativeChatRunHeaderCheck /> : null}
        {working || failed || interrupted || succeeded ? null : (
          <span className="shrink-0">{row.stateWords}</span>
        )}
        {working && countsTime && block.startedAt !== undefined ? (
          <span className="shrink-0 tabular-nums">
            <SubagentElapsed startedAt={block.startedAt} settledAt={null} counting />
          </span>
        ) : null}
        {/* A narrow pane drops the settled time; the state is the news. */}
        {facts ? (
          <span className="hidden shrink-0 tabular-nums @xs/event-row:inline">{facts}</span>
        ) : null}
      </NativeChatRunHeaderButton>
      <NativeChatExpandable open={open}>
        <NativeChatEventDetails id={detailsId} clamp={false} findActive={findActive} rows={false}>
          <NativeChatBackgroundCommandDetails
            block={block}
            label={row.label}
            output={row.commandOutput}
            sentence={exitWords ?? row.sentence}
            outputFile={row.output}
            failed={dotState === 'failed'}
          />
        </NativeChatEventDetails>
      </NativeChatExpandable>
    </div>
  )
}
