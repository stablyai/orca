// `shell`: omp's semantic presentation of a shell command — one line per presentation row, each with its run state.
import { useState } from 'react'
import { X } from 'lucide-react'
import type { TspDocNode, TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readString
} from '../../../../../shared/tsp/tsp-prop-readers'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { NativeChatHighlightedCode } from '@/components/native-chat/markdown/code/NativeChatHighlightedCode'
import { cn } from '@/lib/class-names'
import { keepTerminalFocus } from './tsp-click-action'
import { useTspPreviewExpanded } from './use-tsp-disclosure'
import { useTranslate } from '@/i18n/use-translate'

type ShellEffect = { kind: string; glyph: string; label: string; why: string }
type ShellRow = {
  id: string
  depth: number
  text: string
  active: boolean
  failed: boolean
  skipped: boolean
  meta?: string
  detail?: string
  effects: ShellEffect[]
}

/** Effects that can do harm read as destructive; the rest as cautions. */
const HARMFUL_EFFECTS = new Set(['destructive', 'secret', 'privilege'])

function readEffects(row: TspPropBag): ShellEffect[] {
  const effects: ShellEffect[] = []
  for (const entry of readArray(row, 'effects')) {
    const label = isTspRecord(entry) ? readString(entry, 'label') : undefined
    if (isTspRecord(entry) && label) {
      effects.push({
        kind: readString(entry, 'kind') ?? '',
        glyph: readString(entry, 'glyph') ?? '',
        label,
        why: readString(entry, 'why') ?? ''
      })
    }
  }
  return effects
}

export function readTspShellRows(presentation: TspPropBag): ShellRow[] {
  const rows: ShellRow[] = []
  for (const [index, entry] of readArray(presentation, 'rows').entries()) {
    if (!isTspRecord(entry)) {
      continue
    }
    let text = ''
    let active = readBoolean(entry, 'active') === true
    let failed = readString(entry, 'state') === 'fail'
    for (const segment of readArray(entry, 'segments')) {
      if (isTspRecord(segment)) {
        // A row is one line: control characters in untrusted text would break it.
        text += (readString(segment, 'text') ?? '').replace(/[\r\n\t]/g, ' ')
        active ||= readBoolean(segment, 'active') === true
        failed ||= readString(segment, 'state') === 'fail'
      }
    }
    rows.push({
      id: readString(entry, 'id') ?? `row-${index}`,
      depth: Math.min(12, Math.max(0, readNumber(entry, 'depth') ?? 0)),
      text,
      active,
      failed,
      skipped: readString(entry, 'state') === 'skipped',
      meta: readString(entry, 'meta'),
      detail: readString(entry, 'detail'),
      effects: readEffects(entry)
    })
  }
  return rows
}

/** True when a `shell` node draws anything: it renders nothing without rows. */
export function tspShellHasRows(props: TspPropBag): boolean {
  return readArray(readRecord(props, 'presentation') ?? {}, 'rows').some(isTspRecord)
}

/** The `lines` rows a clamped preview shows: the write head while streaming, then the running row, else the top. */
function previewWindow(
  rows: readonly ShellRow[],
  lines: number,
  stream: boolean,
  running: boolean
): ShellRow[] {
  if (stream) {
    return rows.slice(rows.length - lines)
  }
  const active = running ? rows.findIndex((row) => row.active) : -1
  const start = active < lines ? 0 : Math.min(active - lines + 1, rows.length - lines)
  return rows.slice(start, start + lines)
}

function RowGutter({ row, running }: { row: ShellRow; running: boolean }): React.JSX.Element {
  const t = useTranslate()
  if (running && row.active) {
    return (
      <span
        aria-label={t('components.terminal-pane.tsp.shell.running', 'Running')}
        className="flex w-3 shrink-0 items-center justify-center"
      >
        <AgentWorkingSpinner size={8} />
      </span>
    )
  }
  if (row.failed) {
    return (
      <span
        aria-label={t('components.terminal-pane.tsp.shell.failed', 'Failed')}
        className="flex w-3 shrink-0 items-center justify-center text-destructive"
      >
        <X aria-hidden className="size-3" />
      </span>
    )
  }
  return (
    <span aria-hidden className="w-3 shrink-0 select-none text-chat-foreground-faint">
      {row.depth === 0 ? '$' : ''}
    </span>
  )
}

export function TspShellElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const t = useTranslate()
  const presentation = readRecord(node.props, 'presentation') ?? {}
  const rows = readTspShellRows(presentation)
  const running = readBoolean(presentation, 'running') === true
  const stream = readBoolean(node.props, 'stream') === true
  const cwd = readString(node.props, 'cwd')
  const language = readString(node.props, 'lang') ?? 'bash'
  const previewLines = readNumber(readRecord(node.props, 'preview') ?? {}, 'lines')
  const cardExpanded = useTspPreviewExpanded()
  const [expanded, setExpanded] = useState(false)
  if (rows.length === 0) {
    return null
  }
  const clamped =
    !expanded && !cardExpanded && previewLines !== undefined && rows.length > previewLines
  const shown = clamped ? previewWindow(rows, previewLines, stream, running) : rows
  return (
    <div
      data-tsp-id={node.id}
      data-tsp-kind="shell"
      data-tsp-clamped={clamped || undefined}
      dir="ltr"
      className="min-w-0 max-w-full overflow-hidden rounded-lg border border-chat-code-border bg-chat-code-surface"
    >
      {cwd ? (
        <div
          className="truncate px-3 pt-2 font-mono text-xs text-chat-foreground-faint"
          title={cwd}
        >
          {cwd}
        </div>
      ) : null}
      <div className="scrollbar-sleek overflow-x-auto py-2 font-mono text-chat-code leading-relaxed text-chat-code-foreground">
        {shown.map((row, index) => (
          <div
            key={row.id}
            title={row.detail}
            className={cn(
              'flex min-w-max items-baseline gap-1.5 px-3',
              ((running && !row.active) || row.skipped) && 'opacity-55',
              running && row.active && 'font-semibold'
            )}
          >
            <RowGutter row={row} running={running} />
            <pre
              className="m-0 whitespace-pre"
              style={row.depth > 0 ? { paddingLeft: `${row.depth * 2}ch` } : undefined}
            >
              <code>
                <NativeChatHighlightedCode code={row.text} language={language} streaming={stream} />
              </code>
              {stream && index === shown.length - 1 ? (
                <span
                  aria-hidden
                  className="ml-px inline-block h-[1.1em] w-[0.5ch] translate-y-[0.15em] animate-pulse bg-chat-foreground-faint motion-reduce:animate-none"
                />
              ) : null}
            </pre>
            {row.effects.map((effect) => (
              <span
                key={effect.kind || effect.label}
                title={effect.why || undefined}
                className={cn(
                  'shrink-0 rounded px-1 font-sans text-3xs leading-4',
                  HARMFUL_EFFECTS.has(effect.kind)
                    ? 'bg-destructive/10 text-destructive'
                    : 'bg-status-warning-background text-status-warning-text'
                )}
              >
                {effect.label}
              </span>
            ))}
            {rows.length > 1 && row.meta ? (
              <span className="shrink-0 pl-2 font-sans text-xs text-chat-foreground-faint">
                {row.meta}
              </span>
            ) : null}
          </div>
        ))}
        {clamped ? (
          <button
            type="button"
            onMouseDown={keepTerminalFocus}
            onClick={() => setExpanded(true)}
            className="mt-1 px-3 font-sans text-xs text-chat-foreground-faint hover:text-chat-foreground-strong"
          >
            {t('components.terminal-pane.tsp.moreLines', '{{count}} more lines', {
              count: rows.length - shown.length,
              defaultValue_one: '{{count}} more line'
            })}
          </button>
        ) : null}
      </div>
    </div>
  )
}
