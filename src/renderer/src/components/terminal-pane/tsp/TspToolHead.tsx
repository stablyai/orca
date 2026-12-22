import {
  Bot,
  ChevronRight,
  Code,
  Copy,
  Eye,
  Folder,
  Globe,
  Hourglass,
  ListChecks,
  Pencil,
  Plug,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { spansToPlainText, type TspSpan } from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { TspRunStateGlyph } from './TspRunStateGlyph'
import { keepTerminalFocus } from './tsp-click-action'
import { TspNamedIcon } from './tsp-named-icon'
import { useTspElapsedMs, useTspDispatch } from './tsp-render-context'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'
import {
  TSP_TOOL_RUN_STATE,
  type TspToolApproved,
  type TspToolBadge,
  type TspToolView
} from './tsp-tool-props'
import { formatTspDuration, formatTspElapsed } from './tsp-transcript-format'
import { useTranslate } from '@/i18n/use-translate'

// A Map: program-sent names must not reach inherited object keys.
const TOOL_GLYPHS: ReadonlyMap<string, LucideIcon> = new Map([
  ['bash', SquareTerminal],
  ['shell', SquareTerminal],
  ['exec', SquareTerminal],
  ['eval', Code],
  ['python', Code],
  ['read', Eye],
  ['edit', Pencil],
  ['write', Pencil],
  ['ast_edit', Pencil],
  ['apply_patch', Pencil],
  ['find', Folder],
  ['glob', Folder],
  ['ls', Folder],
  ['search', Search],
  ['grep', Search],
  ['ast_grep', Search],
  ['lsp', Search],
  ['web_search', Globe],
  ['fetch', Globe],
  ['browser', Globe],
  ['task', Bot],
  ['todo', ListChecks],
  ['todo_write', ListChecks],
  ['wait', Hourglass]
])

const APPROVED_LABEL: Readonly<Record<TspToolApproved, string>> = {
  once: 'Allowed once',
  session: 'Allowed for session',
  always: 'Always allowed',
  denied: 'Denied'
}

const DIFF_COUNT_RE = /^([+−-])\d+$/

function ToolGlyph({ glyph: Glyph }: { glyph: LucideIcon }): React.JSX.Element {
  return <Glyph aria-hidden className="size-3.5" />
}

function ToolIcon({ view }: { view: TspToolView }): React.JSX.Element {
  const state = TSP_TOOL_RUN_STATE[view.status]
  if (state === 'running' || state === 'ask') {
    return <TspRunStateGlyph state={state} />
  }
  return (
    <span
      className={cn(
        'relative flex size-3.5 shrink-0 items-center justify-center',
        state === 'failed' ? 'text-destructive' : 'text-chat-foreground-faint',
        state === 'pending' && 'animate-pulse motion-reduce:animate-none'
      )}
    >
      <ToolGlyph
        glyph={view.name.startsWith('mcp__') ? Plug : (TOOL_GLYPHS.get(view.name) ?? Wrench)}
      />
      {view.expired ? (
        <span aria-hidden className="absolute h-px w-4 -rotate-45 bg-current" />
      ) : null}
    </span>
  )
}

/** A path's directory dims and its file name carries the weight; other kinds keep the program's spans. */
function ToolTarget({ view }: { view: TspToolView }): React.JSX.Element | null {
  const { target, targetKind } = view
  if (target.length === 0) {
    return null
  }
  const plain = target.every((span) => !span.s && !span.fg) ? spansToPlainText(target) : null
  const base = 'min-w-0 truncate'
  if (targetKind === 'path' && plain !== null) {
    const slash = plain.lastIndexOf('/')
    return (
      <span className={cn(base, 'font-mono text-chat-code')} title={view.href ?? plain}>
        {slash !== -1 ? (
          <span className="text-chat-foreground-faint">{plain.slice(0, slash + 1)}</span>
        ) : null}
        <span className="text-chat-foreground">{plain.slice(slash + 1)}</span>
      </span>
    )
  }
  if (targetKind === 'pattern' || targetKind === 'query') {
    return (
      <span className={cn(base, 'font-mono text-chat-code text-chat-foreground-strong')}>
        “<TspRichText spans={target} className="whitespace-pre" />”
      </span>
    )
  }
  return (
    <span
      className={cn(
        base,
        targetKind === 'command'
          ? 'font-mono text-chat-code text-chat-foreground'
          : 'text-chat-foreground-faint'
      )}
      title={plain ?? undefined}
    >
      <TspRichText spans={target} className="whitespace-pre" />
    </span>
  )
}

function MetaEntry({ spans }: { spans: readonly TspSpan[] }): React.JSX.Element {
  const plain = spans.every((span) => !span.s && !span.fg) ? spansToPlainText(spans) : null
  if (plain === null || !plain.split(' ').some((word) => DIFF_COUNT_RE.test(word))) {
    return <TspRichText spans={spans} className="whitespace-pre" />
  }
  // `+8 −1`: the counts take the diff colours, like native chat's edit rows.
  const words: { at: number; text: string }[] = []
  let at = 0
  for (const text of plain.split(/(\s+)/)) {
    words.push({ at, text })
    at += text.length
  }
  return (
    <span className="whitespace-pre">
      {words.map(({ at: offset, text }) => {
        const sign = DIFF_COUNT_RE.exec(text)?.[1]
        return (
          <span
            key={offset}
            className={cn(
              sign === '+' && 'text-chat-diff-added',
              (sign === '−' || sign === '-') && 'text-chat-diff-removed'
            )}
          >
            {text}
          </span>
        )
      })}
    </span>
  )
}

export function TspHeadBadge({ badge }: { badge: TspToolBadge }): React.JSX.Element {
  return (
    <span
      title={badge.title}
      className={cn(
        'inline-flex h-4 shrink-0 items-center whitespace-nowrap rounded border border-chat-code-border px-1 text-3xs leading-none',
        badge.tone ? TSP_TONE_TEXT_CLASS[badge.tone] : 'text-chat-foreground-faint'
      )}
    >
      {badge.text}
    </span>
  )
}

/** Live while running (the only part that re-renders each second), else the final duration. */
function ToolDuration({
  node,
  view
}: {
  node: TspDocNode
  view: TspToolView
}): React.JSX.Element | null {
  const running = view.status === 'running'
  const elapsed = useTspElapsedMs(node, 'age', !running)
  const ms = running ? elapsed : view.took
  if (ms === undefined || (!running && ms < 1000)) {
    return null
  }
  return (
    <span className="shrink-0 text-xs tabular-nums text-chat-foreground-faint">
      {running ? formatTspElapsed(ms) : formatTspDuration(ms)}
    </span>
  )
}

function HeadActions({
  node,
  view
}: {
  node: TspDocNode
  view: TspToolView
}): React.JSX.Element | null {
  const t = useTranslate()
  const dispatch = useTspDispatch()
  const { command, tools } = view
  if (!command && tools.length === 0) {
    return null
  }
  return (
    // Visually hidden, not `display: none`: the actions stay reachable by focus and assistive tech.
    <span className="sr-only flex shrink-0 items-center gap-0.5 group-hover/tsp-tool-head:not-sr-only group-focus-within/tsp-tool-head:not-sr-only">
      {command ? (
        <Button
          type="button"
          variant="chat-tool"
          size="icon-xs"
          title={t('components.terminal-pane.tsp.tool.copyCommand', 'Copy command')}
          aria-label={t('components.terminal-pane.tsp.tool.copyCommand', 'Copy command')}
          onMouseDown={keepTerminalFocus}
          onClick={() => void navigator.clipboard?.writeText(command)}
        >
          <Copy />
        </Button>
      ) : null}
      {tools.map((tool) => (
        <Button
          key={tool.id}
          type="button"
          variant={tool.danger ? 'ghost-muted-destructive' : 'chat-tool'}
          size={tool.icon ? 'icon-xs' : 'xs-compact'}
          title={tool.disabled || tool.label}
          aria-label={tool.label}
          aria-pressed={tool.on || undefined}
          disabled={tool.disabled !== undefined}
          onMouseDown={keepTerminalFocus}
          onClick={() => dispatch({ ev: 'action', id: node.id, act: tool.id })}
        >
          {tool.icon ? <TspNamedIcon name={tool.icon} /> : tool.label}
        </Button>
      ))}
    </span>
  )
}

/** One line: state icon, title, target, facts, timing; the whole line toggles a collapsible call. */
export function TspToolHead({
  node,
  view,
  collapsed,
  onToggle,
  showCommand
}: {
  node: TspDocNode
  view: TspToolView
  collapsed: boolean
  onToggle: (() => void) | null
  /** Draw `command` in the head: nothing in the visible body shows it. */
  showCommand: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const failed = view.status === 'error'
  const content = (
    <>
      <ToolIcon view={view} />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span
          className={cn(
            'shrink-0 font-medium',
            failed ? 'text-destructive' : 'text-chat-foreground',
            view.expired && 'line-through decoration-chat-foreground-faint',
            view.status === 'cancelled' && 'text-chat-foreground-faint'
          )}
        >
          <TspRichText spans={view.title.length > 0 ? view.title : [{ t: view.name }]} />
        </span>
        <ToolTarget view={view} />
        {showCommand && view.command ? (
          <span
            className="min-w-0 truncate font-mono text-chat-code text-chat-foreground"
            title={view.command}
          >
            {view.command.replace(/\s*\n\s*/g, ' ⏎ ')}
          </span>
        ) : null}
        {view.meta.map((spans) => (
          <span
            key={spansToPlainText(spans)}
            className="shrink-0 text-xs tabular-nums text-chat-foreground-faint"
          >
            <MetaEntry spans={spans} />
          </span>
        ))}
        {view.badges.map((badge) => (
          <TspHeadBadge key={badge.text} badge={badge} />
        ))}
      </span>
      {view.note.length > 0 ? (
        <span className="shrink-0 text-xs text-chat-warning">
          <TspRichText spans={view.note} className="whitespace-pre" />
        </span>
      ) : null}
      {view.exit !== undefined ? (
        <span className="shrink-0 rounded bg-destructive/10 px-1 font-mono text-3xs leading-4 text-destructive">
          {t('components.terminal-pane.tsp.tool.exitCode', 'exit {{code}}', { code: view.exit })}
        </span>
      ) : null}
      {view.approved ? (
        <span
          className={cn(
            'shrink-0 text-xs',
            view.approved === 'denied' ? 'text-destructive' : 'text-status-success'
          )}
        >
          {APPROVED_LABEL[view.approved]}
        </span>
      ) : null}
      <ToolDuration node={node} view={view} />
      {onToggle ? (
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
            !collapsed && 'rotate-90'
          )}
        />
      ) : null}
    </>
  )
  const lineClass =
    'flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-sm'
  return (
    <div className="group/tsp-tool-head flex min-w-0 items-center gap-1" title={view.intent}>
      {onToggle ? (
        <button
          type="button"
          aria-expanded={!collapsed}
          onMouseDown={keepTerminalFocus}
          onClick={onToggle}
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
      <HeadActions node={node} view={view} />
    </div>
  )
}
