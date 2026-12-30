import { useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactElement } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import { isSharedThreadHome } from '../../worktree-list/listing/no-project-rows'
import type { CardThreads } from './unified-threads-store'
import { useCardTabActions } from './use-card-tab-actions'

/** A card of its own for each tab of an unnamed thread: they share a folder, not a subject. */
export function TabCards({
  card,
  rows,
  agentRowCount = 0,
  draw
}: {
  card: WorktreeCardController
  rows: CardThreads
  /** Agent rows listed beside these cards. They speak for the workspace, so a card then says only its own. */
  agentRowCount?: number
  draw: (card: WorktreeCardController) => ReactElement
}): React.JSX.Element {
  const { worktree } = card
  const { tabs, earlier } = rows
  const t = useTranslate()
  const inSharedFolder = isSharedThreadHome(worktree, t('startPage.noProject', 'No project'))
  const actions = useCardTabActions(worktree.hostId)
  const frontId =
    useAppStoreFields(
      ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
      (state) => selectActiveTabForWorktree(state, worktree.id)?.id
    ) ?? tabs[0].id
  const unreadIds = useAppStoreKey(
    'unreadTerminalTabs',
    useShallow((unread) => tabs.filter((tab) => unread[tab.entityId]).map((tab) => tab.id))
  )
  const unreadTabs = useMemo(() => new Set(unreadIds), [unreadIds])
  const ref = useRef<HTMLDivElement>(null)
  // Navigation marks a card active before React does. When the front tab then changes, that mark is stale.
  useLayoutEffect(() => {
    ref.current
      ?.querySelectorAll(':scope > :not([data-front-tab-card]) [data-worktree-card-active]')
      .forEach((surface) => surface.removeAttribute('data-worktree-card-active'))
  })

  const cardFor = (tab: Tab, index: number): WorktreeCardController => {
    const front = tab.id === frontId
    // Without a tab to blame, the workspace's mark goes to the one that opens with it.
    const unread = unreadTabs.size > 0 || agentRowCount > 0 ? unreadTabs.has(tab.id) : front
    return {
      ...card,
      tab: {
        tab,
        among: tabs.length + agentRowCount,
        minimalList: card.newCardStyleV2,
        besideAgents: agentRowCount > 0,
        inSharedFolder
      },
      showStatus: card.showStatus && agentRowCount === 0,
      // One line, so it is the Minimal card whichever style the list draws.
      newCardStyle: true,
      newCardStyleV2: true,
      compactCards: false,
      worktree: unread || !worktree.isUnread ? worktree : { ...worktree, isUnread: false },
      showUnreadEmphasis: unread && card.showUnreadEmphasis,
      isActive: card.isActive && front,
      isActiveSurface: card.isActiveSurface && front,
      // The workspace is selected once, so one card says so.
      isMultiSelected: card.isMultiSelected && front,
      handleClick: (event: MouseEvent<HTMLDivElement>) => {
        if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
          return
        }
        if (card.isDeleting || card.onSelectionGesture?.(event, worktree)) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        card.onWorktreeCardClick?.()
        void actions.open(tab)
      },
      showDeleteQuickAction: !card.isDeleting,
      handleWorkspaceQuickAction: (event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault()
        event.stopPropagation()
        // A second click could hit the next card after this one goes.
        if (event.detail <= 1) {
          void actions.close(tab)
        }
      },
      threadRows:
        index === tabs.length - 1 && earlier.length > 0
          ? { terminals: [], tabs: [], replacesTitle: false, earlier, agents: 'none' }
          : undefined
    }
  }
  return (
    <div ref={ref} className="flex flex-col gap-[5px]">
      {tabs.map((tab, index) => (
        <div key={tab.id} data-front-tab-card={tab.id === frontId ? '' : undefined}>
          {draw(cardFor(tab, index))}
        </div>
      ))}
    </div>
  )
}
