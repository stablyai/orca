import { useEffect, useRef } from 'react'
import { botItemUidOfPaneKey } from '../../../src/shared/bots/chats/bot-notification-pane-keys'
import type { BotPanelOpen } from '../bots/panel/MobileBotPanel'
import { BOT_ITEMS_OPEN_PANE_KEY, readBotSettingsPaneKey } from '../bots/items/bot-items-page-host'

type PaneRequest = { value: string } | null

/** Opens the bot's Items page, an item or its settings where the session's pane request names one,
 *  once per request. */
export function useBotPaneRequestOpen(args: {
  paneRequest: PaneRequest
  itemsOnPhone: boolean
  initial: { paneRequest: PaneRequest } | null
  itemsList: BotPanelOpen
  openBotPanel: (open: BotPanelOpen) => void
  openBotPanelWithOptions: (open: BotPanelOpen, options?: { restored?: boolean }) => void
}) {
  const { paneRequest, itemsOnPhone, initial, itemsList, openBotPanel, openBotPanelWithOptions } =
    args
  // An item question's push or cold/handed-off Items route opens once the bot is read.
  const openedPaneRequest = useRef<PaneRequest>(null)
  useEffect(() => {
    if (!itemsOnPhone || openedPaneRequest.current === paneRequest) {
      return
    }
    const itemUid = botItemUidOfPaneKey(paneRequest?.value)
    if (itemUid) {
      openedPaneRequest.current = paneRequest
      openBotPanel(
        initial?.paneRequest === paneRequest ? { item: itemUid, only: true } : { item: itemUid }
      )
    } else if (paneRequest?.value === BOT_ITEMS_OPEN_PANE_KEY) {
      openedPaneRequest.current = paneRequest
      openBotPanelWithOptions(itemsList, { restored: true })
    } else if (readBotSettingsPaneKey(paneRequest?.value)) {
      openedPaneRequest.current = paneRequest
      // A row's menu opens settings over the chat beneath, so their Back returns to it in one step.
      openBotPanel({ settings: undefined, fromChat: true })
    }
  }, [paneRequest, itemsOnPhone, initial, openBotPanel, openBotPanelWithOptions])
}
