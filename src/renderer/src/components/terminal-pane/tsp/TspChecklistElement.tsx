import { ChevronRight, ListChecks } from 'lucide-react'
import type { TspDocNode, TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readEnum,
  readString,
  readText,
  type TspSpan
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { TspRunStateGlyph, type TspRunState } from './TspRunStateGlyph'
import { keepTerminalFocus } from './tsp-click-action'
import { useTspDisclosure } from './use-tsp-disclosure'
import { useTranslate } from '@/i18n/use-translate'

const ITEM_STATES = ['pending', 'active', 'done', 'dropped', 'blocked'] as const
type TspChecklistItemStatus = (typeof ITEM_STATES)[number]
type ChecklistItem = {
  id: string
  text: readonly TspSpan[]
  status: TspChecklistItemStatus
  note: readonly TspSpan[]
}
type ChecklistPhase = {
  id: string
  title: readonly TspSpan[]
  items: readonly ChecklistItem[]
  collapsed: boolean
}

const ITEM_RUN_STATE: Readonly<Record<TspChecklistItemStatus, TspRunState>> = {
  pending: 'pending',
  active: 'running',
  done: 'done',
  dropped: 'dropped',
  blocked: 'blocked'
}

function readItems(phase: TspPropBag): ChecklistItem[] {
  const items: ChecklistItem[] = []
  for (const entry of readArray(phase, 'items')) {
    const id = isTspRecord(entry) ? readString(entry, 'id') : undefined
    if (isTspRecord(entry) && id) {
      items.push({
        id,
        text: readText(entry, 'text'),
        status: readEnum(entry, 'status', ITEM_STATES) ?? 'pending',
        note: readText(entry, 'note')
      })
    }
  }
  return items
}

export function readTspChecklistPhases(props: TspPropBag): ChecklistPhase[] {
  const phases: ChecklistPhase[] = []
  for (const entry of readArray(props, 'phases')) {
    const id = isTspRecord(entry) ? readString(entry, 'id') : undefined
    if (isTspRecord(entry) && id) {
      phases.push({
        id,
        title: readText(entry, 'title'),
        items: readItems(entry),
        collapsed: readBoolean(entry, 'collapsed') === true
      })
    }
  }
  return phases
}

function ChecklistRow({ item }: { item: ChecklistItem }): React.JSX.Element {
  return (
    <li className="flex min-w-0 flex-col">
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        <TspRunStateGlyph state={ITEM_RUN_STATE[item.status]} />
        <span
          className={cn(
            'min-w-0',
            item.status === 'active' && 'font-medium text-chat-foreground-strong',
            item.status === 'pending' && 'text-chat-foreground',
            item.status === 'blocked' && 'text-chat-foreground',
            item.status === 'done' && 'text-chat-foreground-faint',
            item.status === 'dropped' && 'text-chat-foreground-faint line-through'
          )}
        >
          <TspRichText spans={item.text} />
        </span>
      </div>
      {item.note.length > 0 ? (
        <div
          className={cn(
            'pl-5.5 text-xs',
            item.status === 'blocked' ? 'text-chat-warning' : 'text-chat-foreground-faint'
          )}
        >
          <TspRichText spans={item.note} />
        </div>
      ) : null}
    </li>
  )
}

function Phase({
  nodeId,
  phase,
  titled
}: {
  nodeId: string
  phase: ChecklistPhase
  titled: boolean
}): React.JSX.Element {
  const [collapsed, toggle] = useTspDisclosure(nodeId, phase.collapsed, phase.id)
  const finished = phase.items.filter(
    (item) => item.status === 'done' || item.status === 'dropped'
  ).length
  return (
    <section className="flex min-w-0 flex-col">
      {titled ? (
        <button
          type="button"
          aria-expanded={!collapsed}
          onMouseDown={keepTerminalFocus}
          onClick={toggle}
          className="flex min-h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-left text-xs font-medium text-chat-foreground-faint transition-colors hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
              !collapsed && 'rotate-90'
            )}
          />
          <span className="min-w-0 truncate">
            <TspRichText spans={phase.title} />
          </span>
          <span className="shrink-0 tabular-nums font-normal">
            {finished}/{phase.items.length}
          </span>
        </button>
      ) : null}
      {!titled || !collapsed ? (
        <ul className={cn('flex min-w-0 flex-col text-sm', titled && 'pl-1')}>
          {phase.items.map((item) => (
            <ChecklistRow key={item.id} item={item} />
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/** The dock pill: the active item (else the next open one) and overall progress. */
function HudChecklist({ phases }: { phases: readonly ChecklistPhase[] }): React.JSX.Element {
  const t = useTranslate()
  const items = phases.flatMap((phase) => phase.items)
  const current =
    items.find((item) => item.status === 'active') ??
    items.find((item) => item.status === 'pending' || item.status === 'blocked')
  const finished = items.filter((item) => item.status === 'done' || item.status === 'dropped')
  return (
    <div className="flex min-h-6 min-w-0 items-center gap-1.5 text-xs text-chat-foreground-faint">
      {current ? (
        <TspRunStateGlyph state={ITEM_RUN_STATE[current.status]} />
      ) : (
        <ListChecks aria-hidden className="size-3.5 shrink-0" />
      )}
      <span className="min-w-0 truncate text-chat-foreground">
        {current ? (
          <TspRichText spans={current.text} className="whitespace-pre" />
        ) : (
          t('components.terminal-pane.tsp.checklist.allDone', 'All done')
        )}
      </span>
      <span className="shrink-0 tabular-nums">
        {finished.length}/{items.length}
      </span>
    </div>
  )
}

/** A todo list: phases of items, the dock's one-line summary, or a reminder of what is still open. */
export function TspChecklistElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const t = useTranslate()
  const phases = readTspChecklistPhases(node.props)
  const mode = readEnum(node.props, 'mode', ['full', 'hud', 'reminder'] as const) ?? 'full'
  const note = readText(node.props, 'note')
  if (mode === 'hud') {
    return (
      <div data-tsp-id={node.id} data-tsp-kind="checklist" className="min-w-0">
        <HudChecklist phases={phases} />
      </div>
    )
  }
  const shown =
    mode === 'reminder'
      ? phases
          .map((phase) => ({
            ...phase,
            collapsed: false,
            items: phase.items.filter((item) => item.status !== 'done' && item.status !== 'dropped')
          }))
          .filter((phase) => phase.items.length > 0)
      : phases
  return (
    <div
      data-tsp-id={node.id}
      data-tsp-kind="checklist"
      className={cn(
        'flex min-w-0 flex-col gap-1',
        mode === 'reminder' && 'rounded-lg border border-chat-code-border px-2.5 py-2'
      )}
    >
      {mode === 'reminder' ? (
        <div className="flex items-center gap-1.5 text-xs text-chat-foreground-faint">
          <ListChecks aria-hidden className="size-3.5 shrink-0" />
          {note.length > 0 ? (
            <TspRichText spans={note} />
          ) : (
            t('components.terminal-pane.tsp.checklist.stillOpen', 'Still open')
          )}
        </div>
      ) : null}
      {shown.map((phase) => (
        <Phase key={phase.id} nodeId={node.id} phase={phase} titled={shown.length > 1} />
      ))}
    </div>
  )
}
