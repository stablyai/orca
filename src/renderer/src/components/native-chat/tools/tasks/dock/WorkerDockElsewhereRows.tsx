import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkerDockElsewhereEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { WorkerDockGlyph } from './WorkerDockGlyph'

/** Up to this many chats show as rows; with more, three rows and "+N more chats". */
const ALL_ROWS = 4
const CAPPED_ROWS = 3

/** The Other chats rows to draw and how many chats they leave out. */
export function workerDockElsewhereShown(entries: readonly WorkerDockElsewhereEntry[]): {
  shown: readonly WorkerDockElsewhereEntry[]
  more: number
} {
  return entries.length <= ALL_ROWS
    ? { shown: entries, more: 0 }
    : { shown: entries.slice(0, CAPPED_ROWS), more: entries.length - CAPPED_ROWS }
}

/** Whether a row can open its chat: only one whose workspace is known. */
export function workerDockElsewhereOpenable(entry: { workspaceId?: string }): boolean {
  return Boolean(entry.workspaceId)
}

/** A row's id in the card's keyboard order and focus tracking, apart from any worker's. */
export function workerDockElsewhereRowId(entry: { source: string }): string {
  return `elsewhere:${entry.source}`
}

export function workerDockElsewhereTitle(t: Translate, entry: { title?: string }): string {
  return entry.title?.trim() || t('components.native-chat.workerDock.untitledChat', 'Untitled chat')
}

const NO_ELSEWHERE: readonly WorkerDockElsewhereEntry[] = []

/** How many run in delegated chats, all together. */
export function workerDockElsewhereRunning(entries: readonly WorkerDockElsewhereEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.running, 0)
}

/** The delegated chat rows the card draws: their ids in keyboard order, how many run, and how many
 * list lines they take. */
export function useWorkerDockElsewhere(
  entries: readonly WorkerDockElsewhereEntry[] = NO_ELSEWHERE
) {
  const view = useMemo(() => workerDockElsewhereShown(entries), [entries])
  // Only rows that can open their chat take focus; the rest are read-only text.
  const ids = useMemo(
    () =>
      view.shown
        .filter(workerDockElsewhereOpenable)
        .map((entry) => ({ id: workerDockElsewhereRowId(entry) })),
    [view]
  )
  return {
    entries,
    ids,
    running: workerDockElsewhereRunning(entries),
    lines: view.shown.length + (view.more ? 1 : 0)
  }
}

/** The chip with delegated chats' work: after this chat's own ("2 running · +25"), or on its own
 * ("25 running") when this chat lists nothing. `spoken` is the same in full words. */
export function workerDockElsewhereChip<Chip extends { label: string; spoken: string }>(
  t: Translate,
  own: Chip,
  ownShown: boolean,
  running: number
): Chip & { elsewhereSpoken: string } {
  if (!running) {
    return { ...own, elsewhereSpoken: '' }
  }

  const elsewhereSpoken = t(
    'components.native-chat.workerDock.elsewhereSpoken',
    '{{count}} workers running in other chats',
    { count: running, defaultValue_one: '{{count}} worker running in other chats' }
  )
  if (ownShown) {
    return {
      ...own,
      label: `${own.label} · +${running}`,
      spoken: `${own.spoken}, ${elsewhereSpoken}`,
      elsewhereSpoken
    }
  }
  const label = t('components.native-chat.workerDock.runningCount', '{{count}} running', {
    count: running
  })
  return { ...own, label, spoken: elsewhereSpoken, elsewhereSpoken }
}

/** Work running in chats this chat handed work to: one read-only row per chat, which opens that
 *  chat. Stop, Clear and approvals stay in the chat that started the workers. */
export function WorkerDockElsewhereRows({
  entries,
  onOpen,
  separate
}: {
  entries: readonly WorkerDockElsewhereEntry[]
  onOpen: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
  separate?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!entries.length) {
    return null
  }
  const { shown, more } = workerDockElsewhereShown(entries)
  return (
    <div
      data-worker-dock-elsewhere=""
      className={separate ? 'mt-1 border-t border-border pt-1' : undefined}
    >
      {shown.map((entry) => {
        const id = workerDockElsewhereRowId(entry)
        const title = workerDockElsewhereTitle(t, entry)
        return (
          <div
            key={id}
            data-worker-dock-row={id}
            className={
              workerDockElsewhereOpenable(entry)
                ? 'group/worker relative flex min-w-0 rounded-md pr-2 hover:bg-accent has-focus-visible:bg-accent'
                : 'relative flex min-w-0 rounded-md pr-2'
            }
          >
            {workerDockElsewhereOpenable(entry) ? (
              <button
                type="button"
                data-worker-dock-open={id}
                aria-label={t(
                  'components.native-chat.workerDock.elsewhereRow',
                  '{{chat}}, {{count}} subworkers running, opens chat',
                  {
                    chat: title,
                    count: entry.running,
                    defaultValue_one: '{{chat}}, {{count}} subworker running, opens chat'
                  }
                )}
                title={title}
                className="flex h-8 min-w-0 flex-1 items-center gap-2 pl-2 text-left text-sm whitespace-nowrap after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                onClick={(event) => onOpen(entry, event.currentTarget)}
              >
                <span className="flex h-5 w-3 shrink-0 items-center justify-center">
                  <WorkerDockGlyph glyph="running" />
                </span>
                <span
                  data-worker-dock-elsewhere-title=""
                  className="min-w-10 flex-1 truncate text-muted-foreground"
                >
                  {title}
                </span>
                <span className="max-w-24 shrink-0 truncate text-xs text-muted-foreground tabular-nums">
                  {t('components.native-chat.workerDock.subworkerCount', '{{count}} subworkers', {
                    count: entry.running,
                    defaultValue_one: '{{count}} subworker'
                  })}
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </button>
            ) : (
              // Its chat's place is unknown here, so it can't be opened: shown, not offered.
              <div
                title={title}
                className="flex h-8 min-w-0 flex-1 items-center gap-2 pl-2 text-sm whitespace-nowrap"
              >
                <span className="sr-only">
                  {t(
                    'components.native-chat.workerDock.elsewhereRowStatic',
                    '{{chat}}, {{count}} subworkers running',
                    {
                      chat: title,
                      count: entry.running,
                      defaultValue_one: '{{chat}}, {{count}} subworker running'
                    }
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className="flex h-5 w-3 shrink-0 items-center justify-center"
                >
                  <WorkerDockGlyph glyph="running" />
                </span>
                <span
                  aria-hidden="true"
                  data-worker-dock-elsewhere-title=""
                  className="min-w-10 flex-1 truncate text-muted-foreground"
                >
                  {title}
                </span>
                <span
                  aria-hidden="true"
                  className="max-w-24 shrink-0 truncate text-xs text-muted-foreground tabular-nums"
                >
                  {t('components.native-chat.workerDock.subworkerCount', '{{count}} subworkers', {
                    count: entry.running,
                    defaultValue_one: '{{count}} subworker'
                  })}
                </span>
              </div>
            )}
          </div>
        )
      })}
      {more ? (
        <p className="flex h-6 items-center pl-7 text-xs text-muted-foreground">
          {t('components.native-chat.workerDock.moreChats', '+{{count}} more chats', {
            count: more,
            defaultValue_one: '+{{count}} more chat'
          })}
        </p>
      ) : null}
    </div>
  )
}
