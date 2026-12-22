import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

/** A reachable bot row's settings button, where its computer opens them for phones, unless its list
 *  opens rows for something else. */
export function homeBotRowSettings(
  row: HomeBotRow,
  settings: boolean,
  onOpen: (row: HomeBotRow, paneKey?: string) => void
): (() => void) | undefined {
  return settings && row.kind === 'bot' && row.offline !== true && row.takesSettings === true
    ? () => onOpen(row, BOT_SETTINGS_OPEN_PANE_KEY)
    : undefined
}
