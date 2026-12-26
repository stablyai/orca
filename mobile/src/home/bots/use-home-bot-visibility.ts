import { useMemo } from 'react'
import { createStoredPreference } from '../../storage/create-stored-preference'
import { useWhileActive } from '../tabs/use-while-active'
import type { MobileHomeData } from '../use-mobile-home-data'
import type { HomeBotRow } from './home-bot-rows'
import { useHomeBotAskLines } from './use-home-bot-ask-lines'

export const { useValue: useShowPausedBots, setValue: setShowPausedBots } =
  createStoredPreference<boolean>({
    key: 'orca:homeShowPausedBots',
    initial: true,
    decode: (raw) => raw !== 'false',
    encode: String,
    saveFailedMessage: 'Show paused bots could not be saved'
  })

export function useHomeBotVisibility(
  data: MobileHomeData,
  active: boolean,
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
) {
  const showPaused = useShowPausedBots()
  const rows = useWhileActive(data.bots.rows, active)
  const source = useWhileActive(data.bots.folderSource, active)
  const asks = useWhileActive(data.needsYou.asks, active)
  const unfetchedItemsByBot = useWhileActive(data.needsYou.unfetchedItemsByBot, active)
  const askingBotIds = useWhileActive(data.needsYou.askingBotIds, active)
  const now = useWhileActive(data.agentList.now, active)
  const listedRows = useMemo(
    () => (showPaused ? rows : rows.filter((row) => row.kind !== 'bot' || !row.bot.paused)),
    [rows, showPaused]
  )
  const folderSource = useMemo(
    () => (showPaused ? source : { ...source, rows: listedRows }),
    [source, listedRows, showPaused]
  )
  // Chat asks resolve against listedRows. Item and access asks carry their own bot.
  const listedAsks = useMemo(
    () => (showPaused ? asks : asks.filter((ask) => ask.kind === 'agent' || !ask.bot.bot.paused)),
    [asks, showPaused]
  )
  const { askLines, askCount } = useHomeBotAskLines({
    asks: listedAsks,
    rows: listedRows,
    unfetchedItemsByBot,
    now,
    onOpenBot
  })
  return {
    showPaused,
    hasRows: rows.length > 0,
    listedRows,
    folderSource,
    askLines,
    askCount,
    askingBotIds
  }
}
