import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import {
  activityEntryNeedsYou,
  activityEntryUnread,
  type ActivityEntry
} from '../../activity/activity-entries'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'
import type { BotForAgent } from './home-bot-route'
import { botFaceState } from './MobileHomeBotFace'

export const HOME_BOTS_SHOW_CHOICES = ['all', 'needsYou', 'unread'] as const
export type HomeBotsFilter = {
  show: (typeof HOME_BOTS_SHOW_CHOICES)[number]
  /** The computer whose bots show, by `placeKey`; null for every computer. */
  place: string | null
}
export const NO_HOME_BOTS_FILTER: HomeBotsFilter = { show: 'all', place: null }

export type HomeBotPlaceChoice = { key: string; label: string }

export function homeBotPlaceChoices(rows: readonly HomeBotRow[]): HomeBotPlaceChoice[] {
  return [...new Map(rows.map((row) => [row.placeKey, row.hostLabel]))].map(([key, label]) => ({
    key,
    label
  }))
}

/** How many choices differ from the defaults; the filter button shows it. */
export const homeBotsFilterCount = (filter: HomeBotsFilter): number =>
  Number(filter.show !== 'all') + Number(filter.place !== null)

/** The rows a filter and a search leave: a bot's name, its computer's or its folder's matches as on desktop. */
export function filterHomeBotRows(
  rows: readonly HomeBotRow[],
  query: string,
  folders: readonly HomeBotFolder[],
  filter: HomeBotsFilter,
  askingBotIds: ReadonlySet<string>
): readonly HomeBotRow[] {
  const kept =
    homeBotsFilterCount(filter) === 0
      ? rows
      : rows.filter(
          (row) =>
            (filter.place === null || row.placeKey === filter.place) &&
            (filter.show === 'all' ||
              (filter.show === 'unread' ? row.unread : botFaceState(row, askingBotIds) === 'ask'))
        )
  if (query.trim() === '') {
    return kept
  }
  const found = botSearchTextMatcher(query, new Map())
  const inFoundFolder = new Set(
    folders.flatMap((folder) => (found(folder.name) ? folder.keys : []))
  )
  return kept.filter(
    (row) => found(row.title) || found(row.hostLabel) || inFoundFolder.has(row.key)
  )
}

/** The bots' activity the same filter and search leave: a chat's or item's title, or its bot's name. */
export function filterHomeBotActivity(
  entries: readonly ActivityEntry[],
  botForAgent: BotForAgent,
  query: string,
  filter: HomeBotsFilter
): readonly ActivityEntry[] {
  const searching = query.trim() !== ''
  if (!searching && homeBotsFilterCount(filter) === 0) {
    return entries
  }
  const found = botSearchTextMatcher(query, new Map())
  return entries.filter((entry) => {
    const bot =
      entry.kind === 'agent'
        ? {
            name: entry.row.entry.bot?.name ?? '',
            place: botForAgent(entry.row)?.placeKey
          }
        : { name: entry.bot.title, place: entry.bot.placeKey }
    const title =
      entry.kind === 'agent' ? entry.row.title : entry.kind === 'item' ? entry.item.title : ''
    return (
      (filter.place === null || bot.place === filter.place) &&
      (filter.show === 'all' ||
        (filter.show === 'unread' ? activityEntryUnread(entry) : activityEntryNeedsYou(entry))) &&
      (!searching || found(bot.name) || found(title))
    )
  })
}
