import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/items/bot-items-page-host'
import type { BotSettingsMenuTarget } from '../../bots/settings/use-bot-settings-menu'
import type { HomeBotRow } from './home-bot-rows'

/** Whether a row is a reachable bot whose computer opens its settings for phones. */
export function homeBotTakesSettings(row: HomeBotRow): boolean {
  return row.kind === 'bot' && row.offline !== true && row.takesSettings === true
}

/** A reachable bot row's settings, where its computer opens them for phones, unless its list opens
 *  rows for something else: its long press menu's and its screen reader action's. */
export function homeBotRowSettings(
  row: HomeBotRow,
  settings: boolean,
  onOpen: (row: HomeBotRow, paneKey?: string) => void
): (() => void) | undefined {
  return settings && homeBotTakesSettings(row)
    ? () => onOpen(row, BOT_SETTINGS_OPEN_PANE_KEY)
    : undefined
}

/** A long-pressed Home bot's menu, found by its key among the rows as they are now: none once the
 *  bot is gone or can no longer open its settings. */
export function homeBotSettingsTarget(
  rows: readonly HomeBotRow[],
  key: string,
  onOpen: (row: HomeBotRow, paneKey?: string) => void
): BotSettingsMenuTarget | undefined {
  const row = rows.find((entry) => entry.key === key)
  const open = row && homeBotRowSettings(row, true, onOpen)
  return row && open ? { title: row.title, open } : undefined
}
