import { Check, Circle, CircleMinus, CircleX, Code, Loader2 } from 'lucide-react'
import { useMemo } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { NativeChatTimelineRightSlot } from '../../messages/events/native-chat-timeline-row'
import { NativeChatHighlightedCode } from '../../markdown/code/NativeChatHighlightedCode'
import { agentJournalToolCallLifecycle } from '../../../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import { formatToolDuration } from '../../../../../../shared/native-chat/tools/native-chat-tool-identity'
import {
  codemodeArgsPreview,
  codemodeMetadataOf,
  codemodeScriptPreview,
  codemodeScriptText,
  stripCodemodeResultHeader,
  type NativeChatCodemodeMetadata,
  type NativeChatCodemodeNestedCall
} from '../../../../../../shared/native-chat/tools/native-chat-codemode'
import type {
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatToolOutput } from '../lines/NativeChatToolOutput'

const CARD_CLASS =
  'min-w-0 overflow-hidden rounded-lg border border-chat-code-border bg-chat-code-surface'

function CallStatusIcon({
  status,
  className
}: {
  status: string
  className?: string
}): React.JSX.Element {
  if (status === 'running') {
    return (
      <Loader2
        aria-hidden
        className={cn('size-3 shrink-0 animate-spin motion-reduce:animate-none', className)}
      />
    )
  }
  if (status === 'ok') {
    return <Check aria-hidden className={cn('size-3 shrink-0', className)} />
  }
  if (status === 'error') {
    return <CircleX aria-hidden className={cn('size-3 shrink-0', className)} />
  }
  if (status === 'cancelled' || status === 'unfinished') {
    return <CircleMinus aria-hidden className={cn('size-3 shrink-0', className)} />
  }
  return <Circle aria-hidden className={cn('size-3 shrink-0', className)} />
}

function formatCost(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`
}

function NestedCallRow({
  call,
  sectionLabel
}: {
  call: NativeChatCodemodeNestedCall
  sectionLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const args = codemodeArgsPreview(call.args, 160)
  const duration = formatToolDuration(call.durationMs, t)
  const failed = call.status === 'error'
  return (
    <li className="min-w-0 py-0.5">
      <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
        <CallStatusIcon
          status={call.status}
          className={cn(
            'translate-y-0.5',
            failed ? 'text-destructive' : 'text-chat-foreground-faint'
          )}
        />
        <span className="sr-only">{`${sectionLabel}: ${call.name} ${call.status}`}</span>
        <span className="shrink-0 text-chat-foreground">{call.name}</span>
        {args ? (
          <span
            dir="auto"
            title={args}
            className="min-w-0 flex-1 truncate font-mono text-chat-code text-chat-foreground-faint"
          >
            {args}
          </span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        {call.cost !== undefined && call.cost > 0 ? (
          <span className="shrink-0 font-mono text-2xs tabular-nums text-chat-foreground-faint">
            {formatCost(call.cost)}
          </span>
        ) : null}
        {duration ? (
          <span className="shrink-0 tabular-nums text-2xs text-chat-foreground-faint">
            {duration}
          </span>
        ) : null}
      </div>
      {call.error ? (
        <p className="mt-0.5 ml-4.5 whitespace-pre-wrap break-words font-mono text-2xs text-destructive">
          {call.error}
        </p>
      ) : null}
    </li>
  )
}

function CodemodeCallList({
  calls,
  metadata
}: {
  calls: readonly NativeChatCodemodeNestedCall[]
  metadata: NativeChatCodemodeMetadata | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (calls.length === 0) {
    return null
  }
  const heading = t('components.native-chat.tool.codemode.calls', 'Tool calls')
  return (
    <section aria-label={heading}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-2xs font-semibold uppercase tracking-wider text-chat-foreground-faint">
          {heading}
        </h4>
        {metadata?.complete === false ? (
          <span className="text-2xs text-chat-foreground-faint">
            {t('components.native-chat.tool.codemode.incomplete', 'Partial list')}
          </span>
        ) : null}
      </div>
      <ul className="mt-1 max-h-64 space-y-0.5 overflow-auto scrollbar-sleek">
        {calls.map((call, index) => (
          <NestedCallRow
            key={`${call.id ?? call.name}:${index}`}
            call={call}
            sectionLabel={heading}
          />
        ))}
      </ul>
    </section>
  )
}

/** Dedicated card for a Pi codemode script: state, script, nested calls, and cleaned output. */
export function NativeChatCodemodeCard({
  call,
  result,
  disclosureKey,
  defaultOpen = false
}: {
  call: NativeChatToolCallBlock
  result?: NativeChatToolResultBlock
  disclosureKey?: string
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { open: expanded, setOpen: setExpanded } = useNativeChatDisclosure(
    disclosureKey,
    defaultOpen
  )
  const lifecycle = agentJournalToolCallLifecycle(call)
  const running = lifecycle === 'running'
  const failed = result?.isError === true || call.state === 'failed' || lifecycle === 'interrupted'
  const statusLabel = running
    ? t('components.native-chat.tool.codemode.running', 'Running')
    : failed
      ? t('components.native-chat.tool.codemode.failed', 'Failed')
      : t('components.native-chat.tool.codemode.completed', 'Completed')
  const metadata = useMemo(() => codemodeMetadataOf(call, result), [call, result])
  const displayResult = useMemo(() => {
    if (!result) {
      return undefined
    }
    const output = stripCodemodeResultHeader(result.output)
    return output === result.output ? result : { ...result, output }
  }, [result])
  const calls = metadata?.calls ?? []
  const script = codemodeScriptText(call.input)
  const scriptPreview = codemodeScriptPreview(call.input)
  const durationMs = call.durationMs ?? metadata?.durationMs ?? null
  const duration = formatToolDuration(durationMs, t)
  const outputText = displayResult?.output ?? ''
  const showOutput =
    displayResult !== undefined &&
    (outputText.length > 0 || displayResult.fullOutputItemId !== undefined)
  const activeCall = running
    ? (calls.find((entry) => entry.status === 'running') ?? calls.at(-1))
    : undefined
  const activeArgs = activeCall ? codemodeArgsPreview(activeCall.args, 120) : ''

  return (
    <div data-native-chat-codemode-card="" className={CARD_CLASS}>
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="group/codemode flex min-h-8 w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Code aria-hidden className="size-3.5 shrink-0 text-chat-foreground-faint" />
        <span className="shrink-0 font-medium text-chat-foreground">codemode</span>
        {scriptPreview ? (
          <span className="min-w-0 flex-1 truncate font-mono text-chat-code text-chat-foreground-faint">
            {scriptPreview}
          </span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        <span
          className={cn(
            'shrink-0 text-xs',
            failed ? 'text-destructive' : 'text-chat-foreground-faint'
          )}
        >
          {statusLabel}
        </span>
        {duration ? (
          <span className="shrink-0 tabular-nums text-2xs text-chat-foreground-faint">
            {duration}
          </span>
        ) : null}
        {calls.length > 0 ? (
          <span className="shrink-0 text-2xs tabular-nums text-chat-foreground-faint">
            {t('components.native-chat.tool.callCount', '{{count}} tool calls', {
              count: calls.length,
              defaultValue_one: '{{count}} tool call'
            })}
          </span>
        ) : null}
        <NativeChatTimelineRightSlot kind="chevron" open={expanded} className="ms-0 size-3.5" />
      </button>
      {running && activeCall ? (
        <div className="flex min-w-0 items-baseline gap-1.5 border-t border-chat-code-border px-2.5 py-1 text-xs text-chat-foreground-faint">
          <Loader2
            aria-hidden
            className="size-3 shrink-0 translate-y-0.5 animate-spin motion-reduce:animate-none"
          />
          <span className="shrink-0 text-chat-foreground">{activeCall.name}</span>
          {activeArgs ? (
            <span dir="auto" className="min-w-0 flex-1 truncate font-mono text-chat-code">
              {activeArgs}
            </span>
          ) : null}
        </div>
      ) : null}
      <NativeChatExpandable open={expanded}>
        <div className="space-y-2.5 border-t border-chat-code-border px-2.5 py-2">
          {script ? (
            <section aria-label={t('components.native-chat.tool.codemode.script', 'Script')}>
              <h4 className="text-2xs font-semibold uppercase tracking-wider text-chat-foreground-faint">
                {t('components.native-chat.tool.codemode.script', 'Script')}
              </h4>
              <pre
                data-native-chat-code-content
                className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-chat-code-border bg-chat-pane p-2 font-mono text-chat-code text-chat-foreground scrollbar-sleek"
              >
                <code>
                  <NativeChatHighlightedCode code={script.code} language="javascript" />
                </code>
              </pre>
            </section>
          ) : null}
          <CodemodeCallList calls={calls} metadata={metadata} />
          {showOutput && displayResult ? (
            <section aria-label={t('components.native-chat.tool.codemode.output', 'Output')}>
              <h4 className="mb-1 text-2xs font-semibold uppercase tracking-wider text-chat-foreground-faint">
                {t('components.native-chat.tool.codemode.output', 'Output')}
              </h4>
              <NativeChatToolOutput body={displayResult} />
            </section>
          ) : null}
          {metadata?.fullOutputPath ? (
            <p className="break-words font-mono text-2xs text-chat-foreground-faint">
              {t('components.native-chat.tool.codemode.fullOutput', 'Full output: {{path}}', {
                path: metadata.fullOutputPath
              })}
            </p>
          ) : null}
        </div>
      </NativeChatExpandable>
    </div>
  )
}
