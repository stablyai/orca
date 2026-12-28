import { useCallback, useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useBots } from '@/lib/bot-catalog'
import { useTranslate } from '@/i18n/use-translate'
import {
  DashboardCompanionSheet,
  type DashboardCompanionSheetBodyProps
} from '@/components/dashboard/DashboardCompanionSheet'
import { openBotFromSidebar } from '../sidebar/rows/BotRow'
import type { BotBoardCard } from '../../../../../shared/bots/bot-board-snapshot'
import { BotDashboardBoard } from './BotDashboardBoard'
import { BotDashboardPopoutPublisher } from './BotDashboardPopoutPublisher'
import { BotDashboardSettingsMenu } from './BotDashboardSettingsMenu'
import { canOpenAgentDashboardPopout } from '@/components/dashboard/settings/agent-dashboard-open-mode'
import { showWorkspaceListThen } from '@/components/app-rail/app-rail-navigation'
import { useBotBoardSnapshot } from './bot-board-card-sources'
import { useBotDashboardFacts } from './use-bot-dashboard-facts'

// Bumped on each open: a bot open still pending from an earlier board must not close a reopened one.
let boardSession = 0

/** Mounted only while open, so the board's per-bot reads stay off the closed path. */
function BotDashboardDrawerBody({
  onClose,
  onFocusHandoff,
  onMenuOpenChange
}: DashboardCompanionSheetBodyProps): React.JSX.Element {
  const { facts, groups } = useBotDashboardFacts()
  const { snapshot, sources } = useBotBoardSnapshot(facts, groups)
  // Opening a bot hands focus to its Home, as clicking its sidebar row does.
  const openBot = useCallback(
    (card: BotBoardCard) => {
      const fact = facts.find((candidate) => candidate.key === card.key)
      if (!fact) {
        return
      }
      const session = boardSession
      openBotFromSidebar(fact.bot, () => {
        if (session === boardSession) {
          onFocusHandoff()
        }
      })
    },
    [facts, onFocusHandoff]
  )
  // Hand off to the pop-out instead of keeping a sheet the setting no longer asks for.
  const switchToPopout = useCallback(() => {
    onFocusHandoff()
    void window.api.dashboard.openBotPopout?.()
  }, [onFocusHandoff])
  return (
    <>
      {sources}
      <BotDashboardBoard
        snapshot={snapshot}
        onOpenBot={openBot}
        onClose={onClose}
        onMenuOpenChange={onMenuOpenChange}
        headerActions={
          // Its one choice is the pop-out, which a paired web client cannot open.
          canOpenAgentDashboardPopout() ? (
            <BotDashboardSettingsMenu
              onModeChanged={(mode) => mode === 'popout' && switchToPopout()}
              onOpenChange={onMenuOpenChange}
            />
          ) : null
        }
      />
    </>
  )
}

type BotDashboardSidebarHostProps = {
  /** The Bots section shows (not Activity): only then can the sheet open. */
  boardShown: boolean
  sidebarOpen: boolean
  workspaceBoardOpen: boolean
  closeWorkspaceBoard: () => void
  leftSidebarStyle?: React.CSSProperties
  statusBarVisible: boolean
}

/** The Bots board as a companion to the sidebar; it yields to the Workspace board as the Agents one does. */
export default function BotDashboardSidebarHost({
  boardShown,
  sidebarOpen,
  workspaceBoardOpen,
  closeWorkspaceBoard,
  leftSidebarStyle,
  statusBarVisible
}: BotDashboardSidebarHostProps): React.JSX.Element | null {
  const t = useTranslate()
  const open = useAppStoreKey('botDashboardDrawerOpen')
  const setOpen = appStoreActions.setBotDashboardDrawerOpen
  // Turning bots off unmounts this host: the sheet and the pop-out go with it.
  useEffect(
    () => () => {
      setOpen(false)
      void window.api.dashboard.closeBotPopout?.()
    },
    [setOpen]
  )
  useEffect(() => {
    if ((!sidebarOpen || !boardShown) && open) {
      setOpen(false)
    }
  }, [boardShown, open, setOpen, sidebarOpen])
  useEffect(() => {
    if (open) {
      boardSession += 1
      closeWorkspaceBoard()
    }
  }, [closeWorkspaceBoard, open])
  useEffect(() => {
    if (workspaceBoardOpen) {
      setOpen(false)
    }
  }, [setOpen, workspaceBoardOpen])
  // The pop-out keeps its board while Activity shows in the sidebar.
  const popoutOpen = useBotDashboardPopoutOpen()
  useOpenBotsFromPopout()
  useOpenSheetFromPopout()
  return (
    <>
      {popoutOpen ? <BotDashboardPopoutPublisher /> : null}
      {sidebarOpen && boardShown ? (
        <DashboardCompanionSheet
          open={open}
          setOpen={setOpen}
          title={t('botDashboard.title', 'Bots')}
          leftSidebarStyle={leftSidebarStyle}
          statusBarVisible={statusBarVisible}
          Body={BotDashboardDrawerBody}
        />
      ) : null}
    </>
  )
}

/** Whether the Bots board's pop-out is open, recovered after this window reloads. */
function useBotDashboardPopoutOpen(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let disposed = false
    const off = window.api.dashboard.onBotPopoutOpenChanged?.(setOpen)
    void window.api.dashboard.getBotPopoutOpen?.().then((next) => {
      if (!disposed) {
        setOpen(next)
      }
    })
    return () => {
      disposed = true
      off?.()
    }
  }, [])
  return open
}

function openSheetDockedFromPopout(): void {
  const store = { getState: useAppStore.getState, setState: useAppStore.setState }
  const { setSidebarOpen, setSidebarBody, setBotDashboardDrawerOpen } = store.getState()
  // The sheet opens beside the Bots section, which Activity replaces.
  setSidebarBody('workspaces')
  // A rail page has no list to dock the sheet beside: go to Workspaces with the list showing.
  if (!showWorkspaceListThen(store, () => setBotDashboardDrawerOpen(true))) {
    setSidebarOpen(true)
    setBotDashboardDrawerOpen(true)
  }
}

/** Return to main window: the pop-out closed and docked the board, so the sheet opens here. */
function useOpenSheetFromPopout(): void {
  useEffect(() => window.api.dashboard.onOpenBotDashboard?.(openSheetDockedFromPopout), [])
}

/** A card clicked in the pop-out opens its bot here, as a click on its sidebar row does. */
function useOpenBotsFromPopout(): void {
  const bots = useBots()
  useEffect(
    () =>
      window.api.dashboard.onOpenBot?.(({ hostId, botId }) => {
        const bot = bots.find((candidate) => candidate.hostId === hostId && candidate.id === botId)
        if (bot) {
          openBotFromSidebar(bot, () => {})
        }
      }),
    [bots]
  )
}
