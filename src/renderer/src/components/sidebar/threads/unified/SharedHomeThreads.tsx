import { useMemo, useState } from 'react'
import { Terminal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useIsSleepingWorktree } from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFields, useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  isThreadHomeWorktree,
  isThreadWorktree
} from '#shared/folder-workspaces/thread-home-worktree'
import { getReadonlyWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import { WORKTREE_CONTEXT_MENU_SCOPE_ATTR } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { useFocusedAgentPaneKey } from '../../workspace-card/activity/focused-agent-row-highlight'
import {
  ThreadAgentRows,
  useCardAgentRoots
} from '../../workspace-card/activity/WorktreeCardAgents'
import {
  ThreadRowCard,
  type ThreadRowLook
} from '../../workspace-card/activity/worktree-card-thread-row'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import {
  useWorktreeCardTitleStatus,
  WorktreeCardTitleStatusProvider
} from '../../workspace-card/surface/worktree-card-title-status'
import type { SidebarThread } from '../thread-record'
import { useStartPageFocused } from '../../use-start-page-focused'
import { useFrontThreadKey } from '../use-front-thread-key'
import { CardThreadRows } from './CardThreadRows'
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
import { useCardThreadRows } from './use-card-thread-rows'

const NO_THREADS: readonly SidebarThread[] = []

/** Whether the folder's threads can stand for it. Anything they cannot show keeps the folder's own card. */
export function useSplitsIntoThreads(card: WorktreeCardController): boolean {
  const t = useTranslate()
  const { worktree } = card
  return (
    isThreadHomeWorktree(worktree) &&
    !isThreadWorktree(worktree) &&
    worktree.pendingFirstAgentMessageRename !== false &&
    card.showInlineAgentList &&
    !card.compactCards &&
    // The list gives the folder this name until the user renames it.
    worktree.displayName === t('startPage.noProject', 'No project') &&
    !worktree.comment.trim() &&
    getReadonlyWorkspaceAttachments(worktree).length === 0 &&
    !worktree.automationProvenance &&
    !worktree.cliProvenance &&
    !card.metaBot &&
    !worktree.removalError &&
    !card.isDeleting &&
    !card.titleRenaming &&
    !card.shouldBeginRename &&
    !card.isLineageDropTarget &&
    card.lineageChildCount === 0 &&
    !card.windowMarkerOwnerKey &&
    !card.windowMarkerLabel &&
    !card.affiliateListMode &&
    !card.compactLine
  )
}

/** The thread whose tab was last in front, or the first one. */
function lastFocused(
  tabs: Tab[] | undefined,
  rootByPane: ReadonlyMap<string, string>,
  terminals: readonly SidebarThread[],
  active: Tab | null
): string | null {
  const chats = getStructuredAgentSessionTabsByPaneKey(tabs)
  const byId = new Map(
    tabs?.filter((tab) => tab.contentType === 'terminal').map((tab) => [tab.entityId, tab])
  )
  let last: string | null = rootByPane.keys().next().value ?? null
  let latest = -1
  const consider = (key: string, tab: Tab | undefined) => {
    if (!tab) {
      return
    }
    const time = tab === active ? Infinity : (tab.lastFocusedAt ?? 0)
    if (time > latest) {
      latest = time
      last = key
    }
  }
  for (const key of rootByPane.keys()) {
    consider(key, chats.get(key) ?? byId.get(parsePaneKey(key)?.tabId ?? ''))
  }
  for (const thread of terminals) {
    consider(thread.paneKey, byId.get(thread.tab.id))
  }
  return last
}

/** The threads of the folder older versions shared, each on a row of its own beside newer threads. */
export function SharedHomeThreads({
  card,
  fallback
}: {
  card: WorktreeCardController
  /** Drawn while no thread is listed, so an open folder never disappears. */
  fallback: React.JSX.Element
}): React.JSX.Element {
  const { worktree } = card
  const { roots } = useCardAgentRoots(worktree.id, worktree.hostId)
  // No agent list folds these rows here.
  const rows = useCardThreadRows(card, { standalone: true })
  const sleeping = useIsSleepingWorktree(worktree.id)
  // Every agent has its row, so the title's roll-up is left with what no agent says.
  const listed = useMemo<WorktreeCardController>(
    () => ({
      ...card,
      agentActivityDisplayMode: 'full',
      // The older styles leave part of the roll-up to their status lane.
      newCardStyleV2: true
    }),
    [card]
  )
  if (roots.length === 0) {
    return fallback
  }
  return (
    <WorktreeCardTitleStatusProvider card={listed} sleeping={sleeping}>
      <ThreadRows card={card} roots={roots} rows={rows} sleeping={sleeping} />
    </WorktreeCardTitleStatusProvider>
  )
}

function ThreadRows({
  card,
  roots,
  rows,
  sleeping
}: {
  card: WorktreeCardController
  roots: readonly string[]
  rows: CardThreads | null
  sleeping: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { worktree } = card
  const terminals = rows?.terminals ?? NO_THREADS
  const actions = useUnifiedThreadActions()
  const status = useWorktreeCardTitleStatus()
  const lines = status?.slotAgentSignals.lines
  const { rootByPane, unreadRoots } = useMemo(() => {
    const rootByPane = new Map(roots.map((key) => [key, key]))
    const unreadRoots = new Set<string>()
    if (lines) {
      const parents = new Map(
        lines.map(({ agent }) => [agent.paneKey, agent.lineage?.parentPaneKey])
      )
      for (const { agent, signal } of lines) {
        let key: string | undefined | null = agent.paneKey
        const seen = new Set<string>()
        while (key && !rootByPane.has(key) && !seen.has(key)) {
          seen.add(key)
          key = parents.get(key)
        }
        const root = key && rootByPane.get(key)
        if (root) {
          for (const child of seen) {
            rootByPane.set(child, root)
          }
          if (signal.kind === 'unread') {
            unreadRoots.add(root)
          }
        }
      }
    }
    return { rootByPane, unreadRoots }
  }, [lines, roots])
  const recent = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) =>
      lastFocused(
        state.unifiedTabsByWorktree[worktree.id],
        rootByPane,
        terminals,
        selectActiveTabForWorktree(state, worktree.id)
      )
  )
  const tabId = recent ? parsePaneKey(recent)?.tabId : undefined
  const leaf = useAppStoreEntry(
    'terminalLayoutsByTabId',
    tabId ?? null,
    (layout) => layout?.activeLeafId
  )
  const pane = tabId && leaf ? `${tabId}:${leaf}` : null
  const startPage = useStartPageFocused()
  const focusedKey = useFocusedAgentPaneKey(worktree.id)
  const frontTerminal = useFrontThreadKey(
    terminals.length > 0 && card.isActiveSurface && !startPage,
    plainTerminalKey
  )
  const focusedRoot = focusedKey ? rootByPane.get(focusedKey) : undefined
  const lastKey =
    focusedRoot ??
    (pane ? rootByPane.get(pane) : undefined) ??
    (recent ? (rootByPane.get(recent) ?? recent) : null)
  const marksLast =
    card.isActiveSurface &&
    !focusedRoot &&
    !terminals.some(({ paneKey }) => paneKey === frontTerminal)
  const unread = status?.unread === true && !unreadRoots.size
  const attention = status?.ownAttention ?? null
  const browserPrompt = status?.pendingBrowserPrompt === true
  const offline = card.isRuntimeDisconnected || card.isSshDisconnected
  const full = card.agentActivityDisplayMode !== 'compact'
  const look = useMemo<ThreadRowLook>(
    () => ({
      card,
      offline,
      sleeping,
      full,
      lastKey,
      marksLast,
      unreadRoots,
      folder: { unread, attention, browserPrompt }
    }),
    [
      card,
      offline,
      sleeping,
      full,
      lastKey,
      marksLast,
      unreadRoots,
      unread,
      attention,
      browserPrompt
    ]
  )
  return (
    // Its menu names the agent row it opens on and keeps the folder's own actions in a submenu.
    <WorktreeContextMenu
      worktree={worktree}
      selectedWorktrees={card.selectedWorktrees}
      // Otherwise a right-click would select the folder, and with it every thread here.
      onContextMenuSelect={card.isMultiSelected ? card.handleContextMenuSelect : undefined}
      onOpenChange={card.detailsHoverControl.setContextMenuOpen}
    >
      {/* Dragging a row would carry the whole folder. */}
      <div className="flex flex-col gap-1.5" onPointerDown={(event) => event.stopPropagation()}>
        <ThreadAgentRows look={look} roots={roots} />
        {actions && terminals.length > 0 ? (
          <div
            role="tree"
            aria-label={t('threads.terminal', 'Terminal')}
            className="flex flex-col gap-1.5"
          >
            {terminals.map((thread) => (
              <TerminalRow
                key={thread.paneKey}
                look={look}
                thread={thread}
                actions={actions}
                selected={card.isActiveSurface && thread.paneKey === frontTerminal}
              />
            ))}
          </div>
        ) : null}
        {rows && rows.earlier.length > 0 ? (
          <div className="pl-3">
            <CardThreadRows card={card} rows={{ ...rows, terminals: NO_THREADS }} tight={false} />
          </div>
        ) : null}
      </div>
    </WorktreeContextMenu>
  )
}

function TerminalRow({
  look,
  thread,
  actions,
  selected
}: {
  look: ThreadRowLook
  thread: SidebarThread
  actions: UnifiedThreadActions
  selected: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const title = thread.paneTitle.trim() || t('threads.terminal', 'Terminal')
  const facts = useThreadRowFacts(thread, false, false)
  // This view has no Done list, so only the toast's Undo brings a thread back.
  const archive = (paneKey: string): void => actions.archive(paneKey, { undoToast: true })
  const open = (): void => actions.open(thread)
  return (
    <ThreadHoverCard thread={thread} facts={{ ...facts, title }} suppressed={menuOpen}>
      <div className="group/thread-hover min-w-0">
        <UnifiedThreadMenu
          thread={thread}
          actions={{ ...actions, archive }}
          onOpenChange={setMenuOpen}
        >
          <div className="min-w-0" {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'thread' }}>
            <ThreadRowCard
              look={look}
              rowKey={thread.paneKey}
              selected={selected}
              title={title}
              tabIndex={0}
              aria-label={title}
              onOpen={open}
              onKeyDown={(event) => {
                if (
                  event.target === event.currentTarget &&
                  (event.key === 'Enter' || event.key === ' ')
                ) {
                  event.preventDefault()
                  open()
                }
              }}
              end={
                <RowDoneButton
                  onArchive={() => archive(thread.paneKey)}
                  time={<ThreadRowTime at={thread.latestTimestamp} layout="compact" />}
                />
              }
              below={<Terminal aria-hidden className="size-3" />}
            />
          </div>
        </UnifiedThreadMenu>
      </div>
    </ThreadHoverCard>
  )
}
