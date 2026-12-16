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
import { sayBackgroundTaskTranslated } from './background-task-words-text'

/** Mounted only while open, so collapsed rows never lay out captured output. */
function CommandOutputPanel({
  command,
  output,
  failed
}: {
  /** Null when the command is already in view (the details dialog). */
  command: string | null
  output: string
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
      <pre
        className={cn(
          'whitespace-pre-wrap px-2 py-1.5 font-mono [overflow-wrap:anywhere]',
          failed ? 'text-destructive' : 'text-chat-foreground-faint'
        )}
      >
        {output}
      </pre>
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
    nativeChatBackgroundTaskRun(block, sayBackgroundTaskTranslated)
  )
  const failed = row.dotState === 'failed'
  const disclosure = useNativeChatDisclosure(`background-task:${block.taskId}`, false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const commandOutput = row.commandOutput
  const discloses = commandOutput !== null && showsCommand
  const open = !showsCommand || disclosure.open
  const failedLastLine = failed && !open ? row.commandOutputLastLine : null
  // Detail lines sit 4px under the title, 2px apart.
  const detailGap = (above: boolean) => (above ? 'mt-0.5' : 'mt-1')
  const isWorking = row.dotState === 'working'
  const header = (
    <>
      {/* The status dot holds the transcript's 14px icon column, so the title meets the text column. */}
      <span className="flex w-3.5 shrink-0 justify-center">
        {isWorking ? (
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
          {row.label}
        </span>
        <span className="ml-auto shrink-0 font-sans text-xs tabular-nums text-chat-foreground-faint">
          {row.status}
        </span>
      </span>
    </>
  )
  return (
    <div className="min-w-0 font-sans text-sm leading-relaxed text-chat-foreground-faint">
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
      {row.sentence === null ? null : (
        <p
          className={cn('mt-1 pl-5 text-xs [overflow-wrap:anywhere]', failed && 'text-destructive')}
        >
          {row.sentence}
        </p>
      )}
      {failedLastLine ? (
        // A collapsed failure keeps one line of why; the dot alone would hide the error.
        <p
          className={cn(
            'truncate pl-5 font-mono text-xs text-destructive',
            detailGap(row.sentence !== null)
          )}
        >
          {failedLastLine}
        </p>
      ) : null}
      {commandOutput === null ? null : (
        <div className="pl-5">
          <NativeChatExpandable open={open}>
            <CommandOutputPanel
              command={showsCommand ? row.label : null}
              output={commandOutput}
              failed={failed}
            />
          </NativeChatExpandable>
        </div>
      )}
      {row.output === null ? null : (
        <p
          className={cn(
            'truncate pl-5 font-mono text-xs text-chat-foreground-faint',
            detailGap(
              row.sentence !== null || failedLastLine !== null || (commandOutput !== null && open)
            )
          )}
        >
          {row.output}
        </p>
      )}
    </div>
  )
}
