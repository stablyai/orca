import { useContext } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '../../../../../../shared/native-chat/transcript/turns/native-chat-background-task-run'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { NativeChatToolRunIcon } from '../lines/NativeChatToolIcon'
import {
  nativeChatLooksLikeCommand,
  nativeChatTidyCommand
} from '../../../../../../shared/native-chat/tools/native-chat-tidy-command'
import { sayBackgroundTaskTranslated } from './background-task-words-text'

/** Mounted only while open, so collapsed rows never lay out captured output. */
function CommandOutputPanel({
  command,
  output,
  outputFile,
  failed
}: {
  /** Null when the command is already in view (the details dialog). */
  command: string | null
  output: string | null
  /** Where the full log lives, kept here rather than on the collapsed row. */
  outputFile: string | null
  failed: boolean
}): React.JSX.Element {
  return (
    <div
      data-native-chat-code-content
      className="mb-1 mt-0.5 max-h-72 overflow-auto rounded-lg scrollbar-sleek border border-chat-code-border bg-chat-code-surface font-mono text-chat-code"
    >
      {command === null ? null : (
        <div className="whitespace-pre-wrap border-b border-chat-code-border px-2 py-1.5 text-chat-foreground [overflow-wrap:anywhere]">
          <span aria-hidden className="select-none text-chat-foreground-faint">
            ${' '}
          </span>
          {command}
        </div>
      )}
      {output === null ? null : (
        <pre
          className={cn(
            'whitespace-pre-wrap px-2 py-1.5 font-mono [overflow-wrap:anywhere]',
            failed ? 'text-destructive' : 'text-chat-foreground-faint'
          )}
        >
          {output}
        </pre>
      )}
      {outputFile === null ? null : (
        <div className="px-2 py-1.5 text-chat-foreground-faint [overflow-wrap:anywhere]">
          {outputFile}
        </div>
      )}
    </div>
  )
}

export function NativeChatBackgroundTaskRun({
  block,
  showsCommand = true
}: {
  block: NativeChatBackgroundTaskBlock
  /** False where the command is already shown above the row: output then reads open, without a disclosure. */
  showsCommand?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // The sayer reads translate(); key the row on `t` so its words follow the UI language.
  const row = recomputeOn([t], () =>
    nativeChatBackgroundTaskRun(block, sayBackgroundTaskTranslated, t)
  )
  const failed = row.dotState === 'failed'
  const disclosure = useNativeChatDisclosure(`background-task:${block.taskId}`, false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const commandOutput = row.commandOutput
  const isCommand = row.kind === 'command'
  // A command row is one line; its output and log path wait behind the disclosure.
  const outputFile = isCommand && showsCommand ? row.output : null
  // A finished command's outcome sentence waits with its log; a failure keeps it as the row's reason.
  const settledSentence =
    isCommand && showsCommand && !failed && row.exitCode === null ? row.sentence : null
  const panelOutput = commandOutput ?? settledSentence
  const discloses = showsCommand && (panelOutput !== null || outputFile !== null)
  const open = !showsCommand || disclosure.open
  // The row names what ran; the `cd … &&` and env setup stay in the tooltip and the open panel.
  const label =
    isCommand && nativeChatLooksLikeCommand(row.label)
      ? nativeChatTidyCommand(row.label)
      : row.label
  const isWorking = row.dotState === 'working'
  const header = (
    <>
      {/* The status mark holds the transcript's 14px icon column, so the title meets the text column. */}
      <span className="flex w-3.5 shrink-0 justify-center">
        {row.exitCode !== null ? (
          // Its exit code carries the outcome, so the glyph matches the command rows in a run.
          <NativeChatToolRunIcon
            iconName="square-terminal"
            className="text-chat-foreground-faint"
          />
        ) : isWorking ? (
          <span
            aria-hidden="true"
            className="inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center"
          >
            <span className="block size-1.5 rounded-full bg-agent-working" />
          </span>
        ) : (
          <AgentStateDot state={row.dotState} size="sm" title={null} />
        )}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="min-w-0 truncate text-chat-foreground" title={row.label}>
          {label}
        </span>
        <span className="ml-auto shrink-0 font-sans text-xs tabular-nums text-chat-foreground-faint">
          {row.exitCode === null ? (
            row.status
          ) : (
            <>
              <span className={cn(row.exitCode !== 0 && 'text-destructive')}>
                {t('components.native-chat.tool.exitCode', 'exit {{value0}}', {
                  value0: row.exitCode
                })}
              </span>
              {/* A narrow pane drops the time; the exit code is the outcome. */}
              {row.duration === null ? null : (
                <span className="hidden @sm/task-row:inline">{` · ${row.duration}`}</span>
              )}
            </>
          )}
        </span>
      </span>
    </>
  )
  return (
    <div className="@container/task-row min-w-0 font-sans text-sm leading-relaxed text-chat-foreground-faint">
      {!discloses ? (
        <div className="flex min-h-6 min-w-0 items-center gap-1.5">{header}</div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            // Opening a tall panel while following the end would push the clicked row away.
            if (!open) {
              transcriptScroll?.readerLeavesEnd()
            }
            disclosure.setOpen(!open)
          }}
          className="flex min-h-6 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {header}
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3.5 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
        </button>
      )}
      {/* A sentence that only says how the command exited repeats the exit code beside it. */}
      {row.sentence === null || row.exitCode !== null || settledSentence !== null ? null : (
        <p
          className={cn('mt-1 pl-5 text-xs [overflow-wrap:anywhere]', failed && 'text-destructive')}
        >
          {row.sentence}
        </p>
      )}
      {panelOutput === null && outputFile === null ? null : (
        <div className="pl-5">
          <NativeChatExpandable open={open}>
            <CommandOutputPanel
              command={showsCommand ? row.label : null}
              output={panelOutput}
              outputFile={outputFile}
              failed={failed}
            />
          </NativeChatExpandable>
        </div>
      )}
      {row.output === null || outputFile !== null ? null : (
        <p
          className={cn(
            'truncate pl-5 font-mono text-xs text-chat-foreground-faint',
            row.sentence !== null || (commandOutput !== null && open) ? 'mt-0.5' : 'mt-1'
          )}
        >
          {row.output}
        </p>
      )}
    </div>
  )
}
