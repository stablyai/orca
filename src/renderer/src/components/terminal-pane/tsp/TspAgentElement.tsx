import { ChevronRight, CornerDownRight, RotateCw } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readText,
  spansToPlainText
} from '../../../../../shared/tsp/tsp-prop-readers'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { cn } from '@/lib/class-names'
import { TspChildren } from './TspNodeView'
import { TspRichText } from './TspRichText'
import { TspRunStateGlyph, type TspRunState } from './TspRunStateGlyph'
import { TspHeadBadge } from './TspToolHead'
import { keepTerminalFocus } from './tsp-click-action'
import { useTspElapsedMs } from './tsp-render-context'
import { readTspBadges } from './tsp-tool-props'
import { formatTspCost, formatTspDuration, formatTspElapsed } from './tsp-transcript-format'
import { useTspDisclosure } from './use-tsp-disclosure'
import { useTranslate } from '@/i18n/use-translate'

const AGENT_STATES = ['pending', 'running', 'done', 'failed', 'aborted', 'idle', 'parked'] as const
type TspAgentStatus = (typeof AGENT_STATES)[number]

const AGENT_RUN_STATE: Readonly<Record<TspAgentStatus, TspRunState>> = {
  pending: 'pending',
  running: 'running',
  done: 'done',
  failed: 'failed',
  aborted: 'cancelled',
  idle: 'idle',
  parked: 'parked'
}

/** The `age` nested in `field` (ms elapsed when sent) counting on from when it was written; ticks only this leaf. */
function LiveAge({
  node,
  field
}: {
  node: TspDocNode
  field: 'stats' | 'tool'
}): React.JSX.Element {
  const elapsed = useTspElapsedMs(node, field)
  return <>{formatTspElapsed(elapsed)}</>
}

function statFacts(stats: Readonly<Record<string, unknown>> | undefined): string[] {
  if (!stats) {
    return []
  }
  const facts: string[] = []
  const tools = readNumber(stats, 'tools')
  if (tools !== undefined && tools > 0) {
    facts.push(`${tools} ${tools === 1 ? 'tool' : 'tools'}`)
  }
  const tokens = readNumber(stats, 'tokens')
  if (tokens !== undefined && tokens > 0) {
    facts.push(`${formatContextTokenCount(tokens)} tok`)
  }
  const contextLabel = readString(stats, 'contextLabel')
  if (contextLabel) {
    facts.push(contextLabel)
  }
  const cost = readNumber(stats, 'cost')
  if (cost !== undefined && cost > 0) {
    facts.push(formatTspCost(cost))
  }
  return facts
}

function AgentTiming({
  node,
  running,
  stats
}: {
  node: TspDocNode
  running: boolean
  stats: Readonly<Record<string, unknown>> | undefined
}): React.JSX.Element | null {
  const age = stats ? readNumber(stats, 'age') : undefined
  const took = stats ? readNumber(stats, 'took') : undefined
  if (running && age !== undefined) {
    return (
      <span className="shrink-0 text-xs tabular-nums text-chat-foreground-faint">
        <LiveAge node={node} field="stats" />
      </span>
    )
  }
  if (took === undefined || took < 1000) {
    return null
  }
  return (
    <span className="shrink-0 text-xs tabular-nums text-chat-foreground-faint">
      {formatTspDuration(took)}
    </span>
  )
}

/** The tool a running agent is in now: `↳ bash  Running tests · 4s`. */
function CurrentTool({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const tool = readRecord(node.props, 'tool')
  const name = tool ? readString(tool, 'name') : undefined
  if (!tool || !name) {
    return null
  }
  const intent = readText(tool, 'intent')
  const age = readNumber(tool, 'age')
  return (
    <div className="flex min-w-0 items-center gap-1.5 pl-7 text-xs text-chat-foreground-faint">
      <CornerDownRight aria-hidden className="size-3 shrink-0" />
      <span className="shrink-0 font-mono text-chat-foreground">{name}</span>
      {intent.length > 0 ? (
        <span className="min-w-0 truncate">
          <TspRichText spans={intent} className="whitespace-pre" />
        </span>
      ) : null}
      {age !== undefined ? (
        <span className="shrink-0 tabular-nums">
          · <LiveAge node={node} field="tool" />
        </span>
      ) : null}
    </div>
  )
}

function RetryLine({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const t = useTranslate()
  const retry = readRecord(node.props, 'retry')
  if (!retry) {
    return null
  }
  const attempt = readNumber(retry, 'attempt')
  const max = readNumber(retry, 'max')
  const delay = readNumber(retry, 'delay')
  const error = readString(retry, 'error')
  return (
    <div className="flex min-w-0 items-center gap-1.5 pl-7 text-xs text-chat-warning">
      <RotateCw aria-hidden className="size-3 shrink-0" />
      <span className="shrink-0">
        {delay !== undefined
          ? t('components.terminal-pane.tsp.agent.retryIn', 'Retry {{attempt}} in {{delay}}', {
              attempt: `${attempt ?? '?'}${max !== undefined ? `/${max}` : ''}`,
              delay: formatTspDuration(delay)
            })
          : t('components.terminal-pane.tsp.agent.retry', 'Retry {{attempt}}', {
              attempt: `${attempt ?? '?'}${max !== undefined ? `/${max}` : ''}`
            })}
      </span>
      {error ? (
        <span className="min-w-0 truncate text-chat-foreground-faint" title={error}>
          {error}
        </span>
      ) : null}
    </div>
  )
}

/** One subagent: state, name, type, task, model and running totals; unfolds to its thread. */
export function TspAgentElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const { props } = node
  const status = readEnum(props, 'status', AGENT_STATES) ?? 'pending'
  const running = status === 'running'
  const name = readString(props, 'name') ?? ''
  const agentType = readString(props, 'agent')
  const task = readText(props, 'task')
  const model = readString(props, 'model')
  const thinking = readString(props, 'thinking')
  const stats = readRecord(props, 'stats')
  const done = stats ? readNumber(stats, 'done') : undefined
  const depth = Math.min(8, Math.max(0, readNumber(props, 'depth') ?? 0))
  const collapsible = readBoolean(props, 'collapsible') === true
  const open = readBoolean(props, 'open') === true
  const [collapsed, toggle] = useTspDisclosure(node.id, readBoolean(props, 'collapsed') === true)
  const expanded = open || !collapsible || !collapsed
  const facts = statFacts(stats)
  const content = (
    <>
      <TspRunStateGlyph state={AGENT_RUN_STATE[status]} />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="shrink-0 font-medium text-chat-foreground">{name}</span>
        {agentType ? (
          <span className="shrink-0 self-center rounded bg-chat-inline-code-surface px-1 text-3xs leading-4 text-chat-foreground-faint">
            {agentType}
          </span>
        ) : null}
        {readTspBadges(props).map((badge) => (
          <span key={badge.text} className="self-center">
            <TspHeadBadge badge={badge} />
          </span>
        ))}
        {task.length > 0 ? (
          <span
            className="min-w-0 truncate text-chat-foreground-faint"
            title={spansToPlainText(task)}
          >
            <TspRichText spans={task} className="whitespace-pre" />
          </span>
        ) : null}
      </span>
      {model ? (
        <span
          className="max-w-40 shrink truncate font-mono text-3xs text-chat-foreground-faint"
          title={thinking ? `${model} · ${thinking}` : model}
        >
          {model}
        </span>
      ) : null}
      {facts.length > 0 ? (
        <span className="shrink-0 text-xs tabular-nums text-chat-foreground-faint">
          {facts.join(' · ')}
        </span>
      ) : null}
      <AgentTiming node={node} running={running} stats={stats} />
      {collapsible && !open ? (
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
        />
      ) : null}
    </>
  )
  const lineClass =
    'flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left text-sm'
  return (
    <div
      data-tsp-id={node.id}
      data-tsp-kind="agent"
      data-tsp-status={status}
      className="min-w-0"
      style={depth > 0 ? { paddingLeft: `${depth * 1.25}rem` } : undefined}
    >
      {collapsible && !open ? (
        <button
          type="button"
          aria-expanded={expanded}
          onMouseDown={keepTerminalFocus}
          onClick={toggle}
          className={cn(
            lineClass,
            'cursor-pointer transition-colors hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          )}
        >
          {content}
        </button>
      ) : (
        <div className={lineClass}>{content}</div>
      )}
      {running ? <CurrentTool node={node} /> : null}
      <RetryLine node={node} />
      {running && done !== undefined ? (
        <div className="ml-7 mr-1.5 mt-0.5 h-0.5 overflow-hidden rounded-full bg-chat-code-border">
          <div
            className="h-full rounded-full bg-agent-working transition-[width] motion-reduce:transition-none"
            style={{ width: `${Math.round(Math.min(1, Math.max(0, done)) * 100)}%` }}
          />
        </div>
      ) : null}
      {expanded && node.children.length > 0 ? (
        <div className="ml-5 flex min-w-0 flex-col gap-1.5 py-1 pl-1.5">
          <TspChildren node={node} />
        </div>
      ) : null}
    </div>
  )
}
