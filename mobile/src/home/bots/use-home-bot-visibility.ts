import { useMemo } from 'react'
import { createStoredPreference } from '../../storage/create-stored-preference'
import { useWhileActive } from '../tabs/use-while-active'
import type { FeedAsk } from '../use-feed-asks'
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

export function useHomeBotSelection(rows: readonly HomeBotRow[], asks: readonly FeedAsk[]) {
  const showPaused = useShowPausedBots()
  const listedRows = useMemo(
    () => (showPaused ? rows : rows.filter((row) => row.kind !== 'bot' || !row.bot.paused)),
    [rows, showPaused]
  )
  // Chat asks resolve against listedRows. Item and access asks carry their own bot.
  const listedAsks = useMemo(
    () => (showPaused ? asks : asks.filter((ask) => ask.kind === 'agent' || !ask.bot.bot.paused)),
    [asks, showPaused]
  )
  return { showPaused, listedRows, listedAsks }
}

export function useHomeBotVisibility(
  data: MobileHomeData,
  active: boolean,
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
) {
  const { showPaused } = data.botList
  const hasRows = useWhileActive(data.bots.rows.length > 0, active)
  const listedRows = useWhileActive(data.botList.listedRows, active)
  const source = useWhileActive(data.bots.folderSource, active)
  const listedAsks = useWhileActive(data.botList.listedAsks, active)
  const unfetchedItemsByBot = useWhileActive(data.needsYou.unfetchedItemsByBot, active)
  const askingBotIds = useWhileActive(data.needsYou.askingBotIds, active)
  const now = useWhileActive(data.agentList.now, active)
  const folderSource = useMemo(
    () => (showPaused ? source : { ...source, rows: listedRows }),
    [source, listedRows, showPaused]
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
    hasRows,
    listedRows,
    folderSource,
    askLines,
    askCount,
    askingBotIds
  }
}
