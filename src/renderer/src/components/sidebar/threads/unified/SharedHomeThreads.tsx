import { useMemo, useState } from 'react'
import { Terminal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useIsSleepingWorktree } from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getReadonlyWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import { WORKTREE_CONTEXT_MENU_SCOPE_ATTR } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { useWorktreeAgentRows } from '../../workspace-card/activity/useWorktreeAgentRows'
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
import { isSharedThreadHome } from '../../worktree-list/listing/no-project-rows'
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
import { TabCards } from './TabCards'
import { ThreadHoverCard } from './ThreadHoverCard'
import { useThreadRowFacts } from './thread-row-facts'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import {
  useUnifiedThreadActions,
  type CardThreads,
  type UnifiedThreadActions
} from './unified-threads-store'
import { useArchivedPanes, useUnarchivedAgentRows } from './unarchived-agent-rows'
import { useCardThreadRows } from './use-card-thread-rows'
import { holdsPane, useThreadHomeTabs, withoutSetAside } from './use-thread-home-tabs'

const NO_THREADS: readonly SidebarThread[] = []
const NO_AGENTS: WorktreeCardController['inlineAgentRows'] = []

/** Whether the folder's threads can stand for it. Anything they cannot show keeps the folder's own card. */
export function useSplitsIntoThreads(card: WorktreeCardController): boolean {
  const t = useTranslate()
  const { worktree } = card
  return (
    isSharedThreadHome(worktree, t('startPage.noProject', 'No project')) &&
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

/** The open tabs no agent row stands for: all of them while the folder has no such row, then only agents'
 *  tabs, such as a chat still asleep after a restart. */
function useTabsWithoutRow(
  card: WorktreeCardController,
  roots: readonly string[]
): { tabs: readonly Tab[]; frontIsTab: boolean; tabUnread: boolean } {
  const { worktree, inlineAgentRows } = card
  const all = useThreadHomeTabs(worktree, true, true)
  const archived = useArchivedPanes(worktree.id)
  const terminals = useAppStoreEntry('tabsByWorktree', all.length > 0 ? worktree.id : null)
  const frontId = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) => (all.length > 0 ? selectActiveTabForWorktree(state, worktree.id)?.id : undefined)
  )
  const tabs = useMemo(() => {
    if (roots.length === 0) {
      return withoutSetAside(all, frontId, archived)
    }
    const isDone = holdsPane(archived)
    const hasRow = holdsPane([...roots, ...inlineAgentRows.map(({ paneKey }) => paneKey)])
    const agentTabIds = new Set(terminals?.filter((tab) => tab.launchAgent).map(({ id }) => id))
    return all.filter(
      (tab) =>
        (tab.contentType === 'agent-session' || agentTabIds.has(tab.entityId)) &&
        !hasRow(tab) &&
        !isDone(tab)
    )
  }, [all, archived, frontId, inlineAgentRows, roots, terminals])
  const tabUnread = useAppStoreKey('unreadTerminalTabs', (unread) =>
    tabs.some(({ entityId }) => unread[entityId])
  )
  return { tabs, frontIsTab: tabs.some(({ id }) => id === frontId), tabUnread }
}

/** The threads of the folder older versions shared, each on a row of its own beside newer threads. */
export function SharedHomeThreads({
  card,
  drawTab,
  fallback
}: {
  card: WorktreeCardController
  drawTab: (card: WorktreeCardController) => React.JSX.Element
  /** Drawn while neither threads nor tabs can stand for the folder, so an open one never disappears. */
  fallback: React.JSX.Element
}): React.JSX.Element {
  const { worktree } = card
  const { roots } = useCardAgentRoots(worktree.id, worktree.hostId)
  // Some card styles leave these out, and the rows need them to tell whose status is whose.
  const agents = useUnarchivedAgentRows(
    worktree.id,
    useWorktreeAgentRows(worktree.id, true, worktree.hostId)
  )
  const withAgents = useMemo(() => ({ ...card, inlineAgentRows: agents }), [card, agents])
  // No agent list folds these rows here.
  const rows = useCardThreadRows(withAgents, { standalone: true })
  const { tabs, frontIsTab, tabUnread } = useTabsWithoutRow(withAgents, roots)
  const sleeping = useIsSleepingWorktree(worktree.id)
  // Every agent has its row, so the title's roll-up is left with what no agent says.
  const listed = useMemo<WorktreeCardController>(
    () => ({
      ...withAgents,
      agentActivityDisplayMode: 'full',
      showInlineAgentList: true,
      // The older styles leave part of the roll-up to their status lane.
      newCardStyleV2: true
    }),
    [withAgents]
  )
  const tabCards = (earlier: readonly SidebarThread[]) => (
    <TabCards
      // The agents here have rows of their own, so no tab may repeat them.
      card={{
        ...card,
        inlineAgentRows: NO_AGENTS,
        showInlineAgentList: false,
        cardProps: card.cardProps.filter((name) => name !== 'inline-agents')
      }}
      rows={{ terminals: NO_THREADS, tabs, replacesTitle: true, earlier, agents: 'none' }}
      agentRowCount={roots.length}
      draw={drawTab}
    />
  )
  if (roots.length === 0) {
    return tabs.length > 0 ? tabCards(rows?.earlier ?? NO_THREADS) : fallback
  }
  const threads = (
    <WorktreeCardTitleStatusProvider card={listed} sleeping={sleeping} standaloneThreads>
      <ThreadRows
        card={card}
        roots={roots}
        rows={rows}
        sleeping={sleeping}
        frontIsTab={frontIsTab}
        tabUnread={tabUnread}
      />
    </WorktreeCardTitleStatusProvider>
  )
  return tabs.length > 0 ? (
    <div className="flex flex-col gap-1.5">
      {threads}
      {tabCards(NO_THREADS)}
    </div>
  ) : (
    threads
  )
}

function ThreadRows({
  card,
  roots,
  rows,
  sleeping,
  frontIsTab,
  tabUnread
}: {
  card: WorktreeCardController
  roots: readonly string[]
  rows: CardThreads | null
  sleeping: boolean
  /** The tab in front has a card of its own. */
  frontIsTab: boolean
  /** A tab's own card says it is unread. */
  tabUnread: boolean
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
    !frontIsTab &&
    !focusedRoot &&
    !terminals.some(({ paneKey }) => paneKey === frontTerminal)
  const unread =
    status?.unread === true &&
    !unreadRoots.size &&
    !tabUnread &&
    !terminals.some((thread) => thread.unread)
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
      takesPress: !frontIsTab,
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
      frontIsTab,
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
              unread={thread.unread}
              tabIndex={0}
              aria-label={
                thread.unread
                  ? t('workspace.activity.unreadLabel', '{{status}} · Unread', { status: title })
                  : title
              }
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
