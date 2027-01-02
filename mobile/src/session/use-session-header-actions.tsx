import { useRef, useState, type ReactNode, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { Folder, GitBranch, MoreHorizontal } from 'lucide-react-native'
import { CountBadge } from '../components/feedback/CountBadge'
import { ItemsIcon, ItemsNeedYouIcon } from '../components/icons/ItemsIcons'
import { asNavBarButton, NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useIsStepping, useOpensBeside } from '../navigation/open-beside'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { prStateIcon } from '../source-control/review/status/pr-state-token'
import { mobileSessionHeaderMenuScopeKey } from './mobile-header-menu-target'
import type { MobileSessionHeaderController } from './MobileSessionHeader'
import { MobileSessionTabsButton } from './tabs/MobileSessionTabsButton'
import type { MobileSessionTabSummary } from './tabs/mobile-session-tab-rows'
import { isPendingTabListed } from './tabs/pending-new-tab'
import { useCachedHostWorktrees } from './tabs/use-cached-host-worktrees'
import type { MobileSessionSidebar } from './tabs/use-mobile-session-sidebar'

/** The workspace's changes, one tap away in a side strip; marked as the sidebar marks them. */
const SourceControlButton = asNavBarButton(function SourceControlButton({
  hostId,
  worktreeId,
  active,
  onPress
}: {
  hostId: string
  worktreeId: string
  active: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const pr = useCachedHostWorktrees(hostId)?.find((row) => row.worktreeId === worktreeId)?.linkedPR
  return (
    <NavBarButton
      icon={pr ? prStateIcon(pr.state) : GitBranch}
      active={active}
      accessibilityLabel={t('session.header.sourceControl', 'Source control')}
      onPress={onPress}
    />
  )
})

type HeaderMenuPlace = {
  anchorRef: RefObject<HostInstance | null>
  align: 'center' | 'end'
  onShowTabs: (() => void) | undefined
}

/** The session bar's own buttons, and where its one menu hangs. */
export function useSessionHeaderActions(
  {
    controller,
    tabs,
    sidebar,
    inRail,
    titleRef
  }: {
    controller: MobileSessionHeaderController
    tabs: readonly MobileSessionTabSummary[]
    sidebar: MobileSessionSidebar
    /** They stand in the side strip. */
    inRail: boolean
    titleRef: RefObject<HostInstance | null>
  },
  press: (action: () => void) => () => void
): { trailing: ReactNode; menu: HeaderMenuPlace; openMenu: (fromTitle?: boolean) => void } {
  const t = useMobileTranslation()
  const { hostId, worktreeId, isFloatingWorkspaceRoute } = controller.route
  const executionHost = useWorkspaceExecutionHost()
  const { setHeaderMoreActionsTarget } = controller.sheets
  const { pendingTab } = controller.presentation
  const { routeBot, itemsOnPhone, openBotPanel } = controller.bot
  const { activePanel, canDockPanel } = controller.screenLayout
  const { handlePanelTap } = controller.panelRoutes
  const { activeSessionTab } = controller.selection
  const { activeSessionTabId } = controller.tabState
  const moreRef = useRef<HostInstance>(null)
  // A bot's home trades ⋯ for its Items; in the side strip both fit, elsewhere the title still opens the menu, centred under it.
  const botItems = itemsOnPhone && routeBot ? routeBot : null
  const [menuUnderTitle, setMenuUnderTitle] = useState(false)
  const openMenu = (fromTitle = false) => {
    setMenuUnderTitle(fromTitle)
    controller.terminalWebview.stopTerminalScroll()
    controller.terminalSend.dismissSoftwareKeyboard()
    const scopeKey = mobileSessionHeaderMenuScopeKey(hostId, worktreeId, executionHost)
    setHeaderMoreActionsTarget({ scopeKey, tabId: activeSessionTab?.id ?? null })
  }
  // In the side strip one tab needs no switcher; what else it opened is in ⋯.
  // Feed's steps take their room, and ⋯ opens the rest.
  const stepping = useIsStepping()
  // With Home's list folded away the work opens beside the chat, a tap for each.
  const working = useOpensBeside() && inRail && canDockPanel && !botItems
  const showsTabs =
    !stepping &&
    !working &&
    (!inRail || tabs.length > 1 || pendingTab !== null || (sidebar.docked && sidebar.open))
  const trailing = (
    <>
      {inRail && !stepping && !botItems && !isFloatingWorkspaceRoute ? (
        <SourceControlButton
          hostId={hostId}
          worktreeId={worktreeId}
          active={canDockPanel && activePanel === 'sourceControl'}
          onPress={press(() => handlePanelTap('sourceControl'))}
        />
      ) : null}
      {working && !stepping && !isFloatingWorkspaceRoute ? (
        <NavBarButton
          icon={Folder}
          active={activePanel === 'files'}
          accessibilityLabel={t('session.sidebar.files', 'Files')}
          onPress={press(() => handlePanelTap('files'))}
        />
      ) : null}
      {botItems ? (
        <NavBarButton
          icon={botItems.needsYou > 0 && !inRail ? ItemsNeedYouIcon : ItemsIcon}
          badge={inRail ? <CountBadge count={botItems.needsYou} /> : undefined}
          active={activePanel === 'items'}
          accessibilityLabel={
            botItems.needsYou > 0
              ? t('session.header.itemsNeedYou', 'Items, {{count}} need you', {
                  count: botItems.needsYou
                })
              : t('session.header.items', 'Items')
          }
          // Docked and open, it closes again as the sidebar row does.
          onPress={press(() =>
            activePanel === 'items' ? handlePanelTap('items') : openBotPanel({ tab: 'items' })
          )}
        />
      ) : null}
      {/* Beside Feed's steps a bot has no room for both; once its tab is known, its title opens the same menu. */}
      {!botItems || (inRail && !(stepping && activeSessionTab)) ? (
        <NavBarButton
          ref={moreRef}
          accessibilityLabel={t('session.header.moreActions', 'More session actions')}
          icon={MoreHorizontal}
          disabled={pendingTab !== null}
          onPress={press(() => openMenu())}
        />
      ) : null}
      {showsTabs ? (
        <MobileSessionTabsButton
          tabs={tabs}
          loaded={tabs.length > 0 || controller.terminalState.terminalsLoaded}
          activeTabId={activeSessionTabId}
          opening={pendingTab !== null && !isPendingTabListed(pendingTab, tabs)}
          active={sidebar.docked && sidebar.open}
          onPress={press(sidebar.toggle)}
        />
      ) : null}
    </>
  )
  // Over the keyboard the side strip has no ⋯ to open from.
  const underTitle = inRail ? menuUnderTitle : botItems !== null
  return {
    trailing,
    openMenu,
    menu: {
      anchorRef: underTitle ? titleRef : moreRef,
      align: underTitle ? 'center' : 'end',
      onShowTabs: showsTabs ? undefined : sidebar.toggle
    }
  }
}
