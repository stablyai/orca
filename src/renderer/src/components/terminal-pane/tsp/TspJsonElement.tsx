// `json`: a raw value as a tree; small containers inline, larger ones folded (local state, no events).
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { isTspRecord, readNumber } from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { keepTerminalFocus } from './tsp-click-action'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

const INLINE_LIMIT = 60

function JsonScalar({ value }: { value: unknown }): React.JSX.Element {
  if (typeof value === 'string') {
    return <span className="text-chat-diff-added">{JSON.stringify(value)}</span>
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return <span className="text-chat-foreground-strong">{String(value)}</span>
  }
  // An empty root container reaches here with no entries to list.
  if (Array.isArray(value) || isTspRecord(value)) {
    return <span>{Array.isArray(value) ? '[]' : '{}'}</span>
  }
  return <span className="text-chat-foreground-faint">null</span>
}

/** `value` as compact JSON, or undefined once it passes `limit` characters; iterative, so depth cannot overflow the stack. */
export function tspCompactJson(value: unknown, limit: number): string | undefined {
  let out = ''
  const pending: ({ literal: string } | { value: unknown })[] = [{ value }]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if ('literal' in next) {
      out += next.literal
    } else if (Array.isArray(next.value)) {
      out += '['
      pending.push({ literal: ']' })
      // Each item adds at least one character, so items past `limit` cannot fit.
      for (let index = Math.min(next.value.length, limit) - 1; index >= 0; index--) {
        pending.push({ value: next.value[index] })
        if (index > 0) {
          pending.push({ literal: ',' })
        }
      }
    } else if (isTspRecord(next.value)) {
      out += '{'
      pending.push({ literal: '}' })
      const entries = Object.entries(next.value).slice(0, limit)
      for (let index = entries.length - 1; index >= 0; index--) {
        pending.push({ value: entries[index][1] })
        pending.push({ literal: `${index > 0 ? ',' : ''}${JSON.stringify(entries[index][0])}:` })
      }
    } else {
      out += JSON.stringify(next.value) ?? 'null'
    }
    if (out.length > limit) {
      return undefined
    }
  }
  return out
}

function entriesOf(value: unknown): [string, unknown][] {
  if (Array.isArray(value)) {
    return value.map((item, index) => [String(index), item])
  }
  return isTspRecord(value) ? Object.entries(value) : []
}

function JsonValue({
  name,
  value,
  open
}: {
  name?: string
  value: unknown
  open: number
}): React.JSX.Element {
  const container = Array.isArray(value) || isTspRecord(value)
  const compact = container ? tspCompactJson(value, INLINE_LIMIT) : undefined
  const fitsInline = compact !== undefined
  const [expanded, setExpanded] = useState(open > 0)
  const key =
    name !== undefined ? <span className="text-chat-foreground-faint">{name}: </span> : null
  if (!container || fitsInline) {
    return (
      <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {key}
        {container ? <span>{compact}</span> : <JsonScalar value={value} />}
      </div>
    )
  }
  const entries = entriesOf(value)
  const [opener, closer] = Array.isArray(value) ? ['[', ']'] : ['{', '}']
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onMouseDown={keepTerminalFocus}
        onClick={() => setExpanded(!expanded)}
        className="-ml-4 flex items-center gap-0.5 rounded-sm text-left hover:bg-accent/20"
      >
        <Chevron aria-hidden className="size-3.5 shrink-0 text-chat-foreground-faint" />
        <span>
          {key}
          {opener}
          {expanded ? null : (
            <span className="text-chat-foreground-faint">
              {` ${entries.length} ${Array.isArray(value) ? 'items' : 'keys'} `}
              {closer}
            </span>
          )}
        </span>
      </button>
      {expanded ? (
        <>
          <div className={cn('border-l border-border pl-4')}>
            {entries.map(([entryName, entry]) => (
              <JsonValue key={entryName} name={entryName} value={entry} open={open - 1} />
            ))}
          </div>
          <div>{closer}</div>
        </>
      ) : null}
    </div>
  )
}

function TspJsonElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const open = readNumber(node.props, 'open') ?? 0
  const value = node.props.value ?? null
  const entries = entriesOf(value)
  return (
    <div
      {...tspBoxDomProps(box)}
      className="scrollbar-sleek min-w-0 overflow-x-auto rounded-lg border border-chat-code-border bg-chat-code-surface py-2 pr-3 pl-7 font-mono text-chat-code leading-relaxed text-chat-code-foreground"
    >
      {entries.length > 0 ? (
        entries.map(([name, entry]) => (
          <JsonValue key={name} name={name} value={entry} open={open} />
        ))
      ) : (
        <JsonScalar value={value} />
      )}
    </div>
  )
}

export const TSP_JSON_ELEMENTS = { json: TspJsonElement }
