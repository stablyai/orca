import { useCallback, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkerDockElsewhereEntry } from '#shared/orchestration/dock/worker-dock'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { WorkerDockRowLine } from './WorkerDockRowLine'
import { workerDockWorkerCount } from './worker-dock-labels'
import { ActivityRowButton } from '@/components/bots/work/ActivityRowButton'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useChatOpensAgentAt } from '@/lib/bots/use-bot-member-limit'
import { cn } from '@/lib/class-names'

/** Whether a row can open its chat: its workspace is known, and this person can open it there. */
function useWorkerDockElsewhereOpenable(): (entry: WorkerDockElsewhereEntry) => boolean {
  const opensAt = useChatOpensAgentAt()
  return useCallback(
    ({ workspaceId, sessionId }) =>
      Boolean(workspaceId) && opensAt({ worktreeId: workspaceId, sessionId }),
    [opensAt]
  )
}

/** A row's id in the card's keyboard order and focus tracking, apart from any worker's. */
function workerDockElsewhereRowId(entry: { source: string }): string {
  return `elsewhere:${entry.source}`
}

function workerDockElsewhereTitle(t: Translate, entry: { title?: string }): string {
  return entry.title?.trim() || t('components.native-chat.workerDock.untitledChat', 'Untitled chat')
}

const NO_ELSEWHERE: readonly WorkerDockElsewhereEntry[] = []

/** How many run in delegated chats, all together. */
function workerDockElsewhereRunning(entries: readonly WorkerDockElsewhereEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.running, 0)
}

/** The delegated chat rows the card draws, every one after this chat's own in the card's one
 *  windowed list: each row's list id, the ids that take focus, how many run, and how many lines. */
export function useWorkerDockElsewhere(
  entries: readonly WorkerDockElsewhereEntry[] = NO_ELSEWHERE
) {
  const openable = useWorkerDockElsewhereOpenable()
  const order = useMemo(
    () => entries.map((entry) => ({ id: workerDockElsewhereRowId(entry), entry })),
    [entries]
  )
  // Only rows that can open their chat take focus; the rest are read-only text.
  const ids = useMemo(() => order.filter((row) => openable(row.entry)), [order, openable])
  return {
    order,
    ids,
    running: workerDockElsewhereRunning(entries),
    lines: entries.length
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

/** The bot whose chat `entry` is, unless it is this chat's own bot or no listed bot's. */
function useElsewhereBotName(entry: WorkerDockElsewhereEntry): string | null {
  const owner = useNativeChatVisualOwner()
  const ownBot = useBotForChat(owner)
  const bot = useBotForChat(
    owner && entry.workspaceId ? { worktreeId: entry.workspaceId, target: owner.target } : null
  )
  return bot && bot.id !== ownBot?.id ? bot.name : null
}

/** One chat this chat handed work to, with work running there: a read-only row that opens that
 *  chat. Stop, Clear and approvals stay in the chat that started the workers. */
export function WorkerDockElsewhereRow({
  entry,
  onOpen
}: {
  entry: WorkerDockElsewhereEntry
  onOpen: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = workerDockElsewhereRowId(entry)
  const chat = workerDockElsewhereTitle(t, entry)
  const botName = useElsewhereBotName(entry)
  const title = botName ? `${botName} · ${chat}` : chat
  const openable = useWorkerDockElsewhereOpenable()(entry)
  const workers = workerDockWorkerCount(t, entry.running)
  return (
    <div
      data-worker-dock-row={id}
      className={cn(
        'relative flex min-w-0 rounded-md',
        openable && 'group/worker hover:bg-accent has-focus-visible:bg-accent'
      )}
    >
      {/* A row that can't be opened is shown, not offered. */}
      <ActivityRowButton
        data-worker-dock-open={openable ? id : undefined}
        disabled={!openable}
        aria-label={
          openable
            ? t(
                'components.native-chat.workerDock.elsewhereRow',
                '{{chat}}, {{count}} workers running, opens chat',
                {
                  chat: title,
                  count: entry.running,
                  defaultValue_one: '{{chat}}, {{count}} worker running, opens chat'
                }
              )
            : t(
                'components.native-chat.workerDock.elsewhereRowStatic',
                '{{chat}}, {{count}} workers running',
                {
                  chat: title,
                  count: entry.running,
                  defaultValue_one: '{{chat}}, {{count}} worker running'
                }
              )
        }
        className="after:absolute after:inset-0 after:rounded-md focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        onClick={(event) => onOpen(entry, event.currentTarget)}
        icon={<WorkerDockGlyph glyph="running" />}
        title={
          <WorkerDockRowLine
            title={
              <span data-worker-dock-elsewhere-title="" title={title}>
                {botName ? (
                  // A long bot name leaves room for the chat's.
                  <span className="flex min-w-0">
                    <span className="max-w-2/3 shrink-0 truncate">{botName}</span>
                    <span className="min-w-0 truncate whitespace-pre">{` · ${chat}`}</span>
                  </span>
                ) : (
                  chat
                )}
              </span>
            }
            detail={workers}
          />
        }
        meta={
          openable ? (
            <ChevronRight aria-hidden="true" className="size-3.5 translate-y-0.5" />
          ) : undefined
        }
      />
    </div>
  )
}
