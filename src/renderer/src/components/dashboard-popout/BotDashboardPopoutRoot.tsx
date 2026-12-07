import { useCallback, useEffect, useState } from 'react'
import { PanelLeftClose } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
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

/** Back to the main window: main docks the board, closes this window and opens the sheet there. */
export function BotDashboardReattach(): React.JSX.Element {
  const t = useTranslate()
  const label = t('botDashboard.reattach', 'Return to main window')
  const reattach = (): void => void window.api.dashboard.reattachBotPopout?.()
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"

            onClick={reattach}
          >
            <PanelLeftClose className="size-3.5" />
            {label}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {t('botDashboard.reattachTooltip', 'Show the board beside the sidebar again')}
        </TooltipContent>
      </Tooltip>
      <BotDashboardSettingsMenu onModeChanged={(mode) => mode === 'in-window' && reattach()} />
    </>
  )
}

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
      headerActions={<BotDashboardReattach />}
    />
  )
}
