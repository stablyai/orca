import { useLayoutEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatToolRunDrawnRow } from '../../runs/use-native-chat-tool-run-window'
import { WorkerDockRow, type WorkerDockOpenState, type WorkerDockRowView } from './WorkerDockRow'
import { workerDockRowDetailAnnouncement } from './WorkerDockRowDetail'
import type { WorkerDockExpandedDetail } from './worker-dock-open'
import type { WorkerDockIdentity } from './worker-dock-groups'
import type { WorkerDockElsewhereEntry } from '#shared/orchestration/dock/worker-dock'
import { WorkerDockElsewhereRow } from './WorkerDockElsewhereRows'
import { cn } from '@/lib/class-names'
import { useWorkerDockListMotion } from './use-worker-dock-list-motion'
import { WorkerDockGrow } from './WorkerDockGrow'
import { workerDockAgentGroupLabel, workerDockBackgroundGroupLabel } from './worker-dock-labels'

/** The open card's drawn rows: agents, background commands, then the chats this chat handed work to
 *  (Other chats), all one windowed list. With agents and commands both listed, each is its own named
 *  group and a quiet label (not a focus stop) sits above the first command row. */
export function WorkerDockGroupedRows({
  items,
  drawn,
  counts,
  small,
  measureRow,
  rows,
  mixed,
  visible,
  pending,
  expandedDetail,
  opened,
  onOpen,
  onAction,
  elsewhere,
  onOpenElsewhere
}: {
  items: readonly WorkerDockIdentity[]
  drawn: readonly NativeChatToolRunDrawnRow[]
  /** Agents are the first rows in `items`; the rest are background work. */
  counts: Record<'workers' | 'subagents' | 'commands' | 'workflows' | 'foreground', number>
  small: boolean
  measureRow: React.RefCallback<HTMLDivElement>
  rows: ReadonlyMap<string, WorkerDockRowView>
  mixed: boolean
  visible: boolean
  pending: ReadonlySet<string>
  expandedDetail?: WorkerDockExpandedDetail | null
  opened: WorkerDockOpenState
  onOpen: (row: WorkerDockRowView, opener: HTMLElement, agentId?: string) => void
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  /** The Other chats rows, after `items` in the list's index order. */
  elsewhere: readonly { id: string; entry: WorkerDockElsewhereEntry }[]
  onOpenElsewhere: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
}) {
  const t = useTranslate()
  const list = useWorkerDockListMotion<HTMLDivElement>({ live: small })
  const { workers, subagents, commands: backgroundRows, workflows, foreground } = counts
  const agentRows = workers + subagents
  const agentGroupLabel = workerDockAgentGroupLabel(t, workers, subagents)
  // Both groups are listed: each is named, and the label sits above the first background row.
  const grouped = agentRows > 0 && backgroundRows > 0
  // A line sets Other chats apart from the background rows above them.
  const divided = backgroundRows > 0
  const commandsLabel = foreground
    ? t('components.native-chat.workerDock.commandsGroup', 'Commands')
    : workerDockBackgroundGroupLabel(t, backgroundRows, workflows)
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
          <WorkerDockGrow>
            <div
              className={cn(
                divided && item.index === items.length && 'mt-0.5 border-t border-border pt-1'
              )}
            >
              <WorkerDockElsewhereRow entry={other.entry} onOpen={onOpenElsewhere} />
            </div>
          </WorkerDockGrow>
        </div>
      )
    }
    const identity = items[item.index]
    const row = rows.get(identity.id)
    return (
      <div key={identity.id} data-index={item.index} {...place(item)}>
        <WorkerDockGrow>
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
            inBackground={foreground > 0 && item.index >= agentRows && !row?.foreground}
            opened={opened}
            onOpen={onOpen}
            onAction={onAction}
          />
        </WorkerDockGrow>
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
    <div ref={list} data-worker-dock-grow-list="" className="relative w-[100cqw]">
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
    </div>
  )
}
