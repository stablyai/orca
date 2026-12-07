import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  DashboardCompanionSheet,
  type DashboardCompanionSheetBodyProps
} from '@/components/dashboard/DashboardCompanionSheet'
import { openBotFromSidebar } from '../BotRow'
import { BotDashboardBoard } from './BotDashboardBoard'
import { useBotDashboardFacts, type BotDashboardFact } from './use-bot-dashboard-facts'

// Bumped on each open: a bot open still pending from an earlier board must not close a reopened one.
let boardSession = 0

/** Mounted only while open, so the board's per-bot reads stay off the closed path. */
function BotDashboardDrawerBody({
  onClose,
  onFocusHandoff,
  onMenuOpenChange
}: DashboardCompanionSheetBodyProps): React.JSX.Element {
  const { facts, groups } = useBotDashboardFacts()
  // Opening a bot hands focus to its Home, as clicking its sidebar row does.
  const openBot = useCallback(
    (fact: BotDashboardFact) => {
      const session = boardSession
      openBotFromSidebar(fact.bot, () => {
        if (session === boardSession) {
          onFocusHandoff()
        }
      })
    },
    [onFocusHandoff]
  )
  return (
    <BotDashboardBoard
      facts={facts}
      groups={groups}
      onOpenBot={openBot}
      onClose={onClose}
      onMenuOpenChange={onMenuOpenChange}
    />
  )
}

type BotDashboardSidebarHostProps = {
  sidebarOpen: boolean
  workspaceBoardOpen: boolean
  closeWorkspaceBoard: () => void
  leftSidebarStyle?: React.CSSProperties
  statusBarVisible: boolean
}

/** The Bots board as a companion to the sidebar; it yields to the Workspace board as the Agents one does. */
export default function BotDashboardSidebarHost({
  sidebarOpen,
  workspaceBoardOpen,
  closeWorkspaceBoard,
  leftSidebarStyle,
  statusBarVisible
}: BotDashboardSidebarHostProps): React.JSX.Element | null {
  const t = useTranslate()
  const open = useAppStore((s) => s.botDashboardDrawerOpen)
  const setOpen = useAppStore((s) => s.setBotDashboardDrawerOpen)
  // Turning bots off or showing Activity unmounts this host: the board goes with it.
  useEffect(() => () => setOpen(false), [setOpen])
  useEffect(() => {
    if (!sidebarOpen && open) {
      setOpen(false)
    }
  }, [open, setOpen, sidebarOpen])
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
  return sidebarOpen ? (
    <DashboardCompanionSheet
      open={open}
      setOpen={setOpen}
      title={t('botDashboard.title', 'Bots')}
      leftSidebarStyle={leftSidebarStyle}
      statusBarVisible={statusBarVisible}
      Body={BotDashboardDrawerBody}
    />
  ) : null
}
