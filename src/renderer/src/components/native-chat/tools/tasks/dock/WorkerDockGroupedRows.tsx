import { useLayoutEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatToolRunDrawnRow } from '../../runs/use-native-chat-tool-run-window'
import { WorkerDockRow, type WorkerDockRowView } from './WorkerDockRow'
import { workerDockRowDetailAnnouncement } from './WorkerDockRowDetail'
import type { WorkerDockExpandedDetail } from './worker-dock-open'
import type { WorkerDockIdentity } from './worker-dock-groups'
import type { WorkerDockElsewhereEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { WorkerDockElsewhereRow } from './WorkerDockElsewhereRows'
import { cn } from '@/lib/class-names'

/** The open card's drawn rows: agents, background commands, then the chats this chat handed work to
 *  (Other chats), all one windowed list. With agents and commands both listed, each is its own named
 *  group and a quiet label (not a focus stop) sits above the first command row. */
export function WorkerDockGroupedRows({
  items,
  drawn,
  agentRows,
  agentGroupLabel,
  grouped,
  small,
  measureRow,
  rows,
  mixed,
  visible,
  pending,
  expandedDetail,
  onOpen,
  onAction,
  elsewhere,
  divided,
  onOpenElsewhere
}: {
  items: readonly WorkerDockIdentity[]
  drawn: readonly NativeChatToolRunDrawnRow[]
  /** How many rows (first in `items`) are agents; the rest are background commands. */
  agentRows: number
  /** Accessible name for the top agent group when commands are also listed. */
  agentGroupLabel: string
  /** Both groups are listed: each is named, and the label sits above the first command row. */
  grouped: boolean
  small: boolean
  measureRow: (element: HTMLDivElement | null) => void
  rows: ReadonlyMap<string, WorkerDockRowView>
  mixed: boolean
  visible: boolean
  pending: ReadonlySet<string>
  expandedDetail?: WorkerDockExpandedDetail | null
  onOpen: (row: WorkerDockRowView, opener: HTMLElement) => void
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  /** The Other chats rows, after `items` in the list's index order. */
  elsewhere: readonly { id: string; entry: WorkerDockElsewhereEntry }[]
  /** A line sets Other chats apart from the background commands above them. */
  divided: boolean
  onOpenElsewhere: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
}) {
  const t = useTranslate()
  const foreground = items.some((item) => rows.get(item.id)?.foreground)
  const commandsLabel = foreground
    ? t('components.native-chat.workerDock.commandsGroup', 'Commands')
    : t('components.native-chat.workerDock.commandsRegion', 'Background commands')
  const openedSeq = expandedDetail?.seq ?? 0
  const openedOpener = expandedDetail?.opener
  useLayoutEffect(() => {
    if (openedSeq && openedOpener?.isConnected) {
      openedOpener
        .closest<HTMLElement>('[data-worker-dock-row]')
        ?.scrollIntoView({ block: 'nearest' })
    }
  }, [openedSeq, openedOpener])
  const renderRow = (item: NativeChatToolRunDrawnRow) => {
    const other = elsewhere[item.index - items.length]
    if (other) {
      return (
        <div key={other.id} data-index={item.index} {...place(item)}>
          <div
            className={cn(
              divided && item.index === items.length && 'mt-0.5 border-t border-border pt-1'
            )}
          >
            <WorkerDockElsewhereRow entry={other.entry} onOpen={onOpenElsewhere} />
          </div>
        </div>
      )
    }
    const identity = items[item.index]
    const row = rows.get(identity.id)
    return (
      <div key={identity.id} data-index={item.index} {...place(item)}>
        {item.index === firstCommand ? (
          // Its group carries the name for assistive technology; the label itself is not a focus stop.
          <div
            aria-hidden="true"
            data-worker-dock-group-label=""
            className="mt-1 flex h-6 items-center pl-8 pt-1 text-xs text-muted-foreground"
          >
            <span className="min-w-0 truncate">{commandsLabel}</span>
          </div>
        ) : null}
        {/* One component either way, so focus on a loading row survives its details arriving. */}
        <WorkerDockRow
          id={identity.id}
          row={row}
          mixed={mixed}
          visible={visible}
          pending={row ? pending.has(row.id) : false}
          expandedDetail={expandedDetail?.id === identity.id ? expandedDetail : null}
          inBackground={foreground && item.index >= agentRows && !row?.foreground}
          onOpen={onOpen}
          onAction={onAction}
        />
      </div>
    )
  }
  const place = (item: NativeChatToolRunDrawnRow) => ({
    ref: small ? undefined : measureRow,
    style: {
      position: small ? ('relative' as const) : ('absolute' as const),
      top: 0,
      left: 0,
      width: '100%',
      transform: small ? undefined : `translateY(${item.start}px)`
    }
  })
  const firstCommand = grouped ? agentRows : -1
  const agents = drawn.filter((item) => item.index < agentRows)
  const commands = drawn.filter((item) => item.index >= agentRows && item.index < items.length)
  const others = drawn.filter((item) => item.index >= items.length)
  // Both wrappers are always drawn, so a row keeps its parent (and focus) when the other group
  // appears or leaves; each is a named group only while both groups are listed and it has rows.
  return (
    <>
      <div
        {...(grouped && agents.length
          ? {
              role: 'group',
              'aria-label': agentGroupLabel
            }
          : {})}
      >
        {agents.map(renderRow)}
      </div>
      <div {...(grouped && commands.length ? { role: 'group', 'aria-label': commandsLabel } : {})}>
        {commands.map(renderRow)}
      </div>
      <div
        data-worker-dock-elsewhere=""
        {...(others.length
          ? {
              role: 'group',
              'aria-label': t('components.native-chat.workerDock.otherChats', 'Other chats')
            }
          : {})}
      >
        {others.map(renderRow)}
      </div>
      <span className="sr-only" aria-live="polite">
        {workerDockRowDetailAnnouncement(
          t,
          expandedDetail ? rows.get(expandedDetail.id) : undefined,
          expandedDetail
        )}
      </span>
    </>
  )
}
