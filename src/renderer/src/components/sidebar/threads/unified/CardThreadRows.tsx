import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import { WORKTREE_CONTEXT_MENU_SCOPE_ATTR } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import type { SidebarThread } from '../thread-record'
import { useStartPageFocused } from '../../use-start-page-focused'
import { useFrontThreadKey } from '../use-front-thread-key'
import { plainTerminalKey } from './plain-terminal-threads'
import { RowDoneButton } from './RowDoneButton'
import { ThreadHoverCard } from './ThreadHoverCard'
import { useThreadRowFacts } from './thread-row-facts'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import {
  useUnifiedThreadActions,
  type CardThreads,
  type UnifiedThreadActions
} from './unified-threads-store'

const MAX_EARLIER = 10
// Survives the virtualizer's remounts; a reload folds them again.
const expandedWorkspaces = new Set<string>()

type Layout = 'compact' | 'full'

const stop = (event: SyntheticEvent) => event.stopPropagation()
const guard = {
  onClick: stop,
  onDoubleClick: stop,
  onMouseDown: stop,
  onPointerDown: stop,
  onKeyDown: (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }
}

/** A card's plain terminals and closed threads, on the same columns as its agent rows. */
export function CardThreadRows({
  card,
  rows: { terminals, earlier, agents },
  tight
}: {
  card: WorktreeCardController
  rows: CardThreads
  /** Nothing sits between the title and these rows or the agents above them. */
  tight: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const actions = useUnifiedThreadActions()
  const identity = getWorktreeHostIdentity(card.worktree)
  const [expanded, setExpanded] = useState(() => expandedWorkspaces.has(identity))
  const startPageFocused = useStartPageFocused()
  const frontTerminal = useFrontThreadKey(
    terminals.length > 0 && !startPageFocused,
    plainTerminalKey
  )
  if (!actions) {
    return null
  }
  // This view has no Done list, so only the toast's Undo brings a thread back.
  const rowActions: UnifiedThreadActions = {
    ...actions,
    archive: (paneKey) => actions.archive(paneKey, { undoToast: true })
  }
  const layout: Layout =
    card.agentActivityDisplayMode === 'compact' || card.compactCards ? 'compact' : 'full'
  const toggle = (): void => {
    if (expanded) {
      expandedWorkspaces.delete(identity)
    } else {
      expandedWorkspaces.add(identity)
    }
    setExpanded(!expanded)
  }
  return (
    <div
      className={cn(
        'flex flex-col',
        layout === 'compact' && 'gap-0.5',
        // Continues the agent list or stands in for it, so it keeps that list's gap instead of the card's.
        (agents === 'list' || (agents === 'none' && tight)) && '-mt-1',
        agents === 'panel' && '-mt-1.5 px-0.5'
      )}
      // Same hook as the agent list: its CSS sets the compact rows' offset.
      data-compact-agent-list={layout === 'compact' || undefined}
      {...guard}
    >
      {terminals.map((thread) => (
        <CardThreadRow
          key={thread.paneKey}
          layout={layout}
          thread={thread}
          actions={rowActions}
          selected={thread.paneKey === frontTerminal}
        />
      ))}
      {earlier.length ? (
        <RowFrame
          layout={layout}
          title={t('threads.earlier', '{{count}} earlier', { count: earlier.length })}
          expanded={expanded}
          onOpen={toggle}
        />
      ) : null}
      {expanded
        ? earlier
            .slice(0, MAX_EARLIER)
            .map((thread) => (
              <CardThreadRow
                key={thread.paneKey}
                layout={layout}
                thread={thread}
                actions={rowActions}
              />
            ))
        : null}
      {expanded && earlier.length > MAX_EARLIER ? (
        <RowFrame
          layout={layout}
          title={t('threads.moreInHistory', '{{count}} more in Session History', {
            count: earlier.length - MAX_EARLIER
          })}
          onOpen={() => appStoreActions.showAiVaultSearch()}
        />
      ) : null}
    </div>
  )
}

function CardThreadRow({
  layout,
  thread,
  actions,
  selected
}: {
  layout: Layout
  thread: SidebarThread
  actions: UnifiedThreadActions
  selected?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const title = thread.paneTitle.trim() || t('threads.untitled', 'New thread')
  const facts = useThreadRowFacts(thread, false, false)
  const [menuOpen, setMenuOpen] = useState(false)
  const closing = !!thread.saved?.pendingClose
  const time = <ThreadRowTime at={thread.latestTimestamp} layout={layout} highlighted={selected} />
  const row = (
    <RowFrame
      layout={layout}
      icon={
        thread.plainTerminal ? (
          <Terminal aria-hidden className="size-3.5" />
        ) : (
          <AgentTypeIcon agentType={thread.agentType} size={layout === 'compact' ? 13 : 14} />
        )
      }
      title={title}
      selected={selected}
      onOpen={() => actions.open(thread)}
      end={
        closing ? (
          time
        ) : (
          <RowDoneButton onArchive={() => actions.archive(thread.paneKey)} time={time} />
        )
      }
    />
  )
  return (
    <ThreadHoverCard thread={thread} facts={{ ...facts, title }} suppressed={menuOpen}>
      <div className="group/thread-hover min-w-0">
        <UnifiedThreadMenu
          thread={thread}
          actions={actions}
          doneDisabled={closing ? 'closing' : undefined}
          onOpenChange={setMenuOpen}
        >
          <div className="min-w-0" {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'thread' }}>
            {row}
          </div>
        </UnifiedThreadMenu>
      </div>
    </ThreadHoverCard>
  )
}

/** The agent row's own box: state column (empty here), icon, title, time. Without an icon it is a quiet line there. */
function RowFrame({
  layout,
  icon,
  title,
  selected,
  expanded,
  onOpen,
  end
}: {
  layout: Layout
  icon?: ReactNode
  title: string
  selected?: boolean
  expanded?: boolean
  onOpen: () => void
  end?: ReactNode
}): React.JSX.Element {
  const compact = layout === 'compact'
  return (
    <div className={compact ? 'ms-2 min-w-0' : undefined}>
      <div
        data-focused-agent-pane={selected ? 'true' : undefined}
        className={cn(
          'group/compact-agent-row worktree-agent-row-hover relative flex min-w-0 cursor-pointer items-center rounded-sm text-[11px]',
          compact ? 'h-6 gap-1 px-1 leading-none' : '-ml-2 gap-1.5 px-2 py-1 leading-snug'
        )}
      >
        <button
          type="button"
          draggable={false}
          aria-label={title}
          aria-expanded={expanded}
          data-earlier-threads-toggle={expanded === undefined ? undefined : ''}
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
        />
        <span aria-hidden className="size-2.5 shrink-0" />
        {icon ? (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none inline-flex shrink-0 items-center justify-center text-muted-foreground',
              compact ? 'w-[13px]' : 'w-3.5'
            )}
          >
            {icon}
          </span>
        ) : null}
        <span
          aria-hidden
          className={cn(
            'pointer-events-none min-w-0 flex-1 truncate',
            selected ? 'text-foreground' : 'text-muted-foreground',
            !icon && 'tabular-nums group-hover/compact-agent-row:text-worktree-sidebar-foreground'
          )}
        >
          {title}
        </span>
        {compact ? end : <span className="flex h-5 shrink-0 items-center justify-end">{end}</span>}
      </div>
    </div>
  )
}
