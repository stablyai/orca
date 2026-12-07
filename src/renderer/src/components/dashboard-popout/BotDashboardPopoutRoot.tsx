import { useCallback, useEffect, useState } from 'react'
import { useAppMenuPaste } from '@/hooks/clipboard/menu/useAppMenuPaste'
import { useAppMenuSelectionActions } from '@/hooks/app-commands/useAppMenuSelectionActions'
import { BotDashboardBoard } from '../bots/dashboard/BotDashboardBoard'
import { BotDashboardSettingsMenu } from '../bots/dashboard/BotDashboardSettingsMenu'
import {
  EMPTY_BOT_BOARD_SNAPSHOT,
  type BotBoardCard,
  type BotBoardSnapshot
} from '../../../../shared/bots/bot-board-snapshot'
import { useDashboardPopoutCloseShortcut } from './use-dashboard-popout-close-shortcut'

/** The Bots board in its own window, drawn from the snapshots the main window sends. */
export function BotDashboardPopoutRoot(): React.JSX.Element {
  useAppMenuPaste()
  useAppMenuSelectionActions()
  useDashboardPopoutCloseShortcut()
  const [snapshot, setSnapshot] = useState<BotBoardSnapshot>(EMPTY_BOT_BOARD_SNAPSHOT)
  useEffect(() => {
    const off = window.api.dashboard.onBotSnapshot?.(setSnapshot)
    // Subscribe first: the replay and the fresh board answer this request.
    void window.api.dashboard.requestBotSnapshot?.()
    return () => off?.()
  }, [])
  const openBot = useCallback((card: BotBoardCard) => {
    void window.api.dashboard.openBot?.({ hostId: card.hostId, botId: card.botId })
  }, [])
  return (
    <BotDashboardBoard
      snapshot={snapshot}
      onOpenBot={openBot}
      containerClassName="h-screen w-screen"
      headerActions={
        // Back to In-window: the setting is saved through main, then this window closes.
        <BotDashboardSettingsMenu
          onModeChanged={(mode) => mode === 'in-window' && window.close()}
        />
      }
    />
  )
}
