import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

/** A reachable bot row's settings button, unless its list opens rows for something else. */
export function homeBotRowSettings(
  row: HomeBotRow,
  settings: boolean,
  onOpen: (row: HomeBotRow, paneKey?: string) => void
): (() => void) | undefined {
  return settings && row.kind === 'bot' && row.offline !== true
    ? () => onOpen(row, BOT_SETTINGS_OPEN_PANE_KEY)
    : undefined
}
