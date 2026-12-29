import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import type { Translate } from '../../i18n/mobile-i18n'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotPlaces } from './home-bot-pins'
import type { HomeBotRow } from './home-bot-rows'
import type { HomeBotAskLine } from './MobileHomeBotListRow'

export const NEEDS_YOU_PREVIEW_CAP = 3

/** Unpinned asking bots in `asks.keys()` order, plus asks held on pinned rows. */
export function collectUnpinnedAskingBots(
  listedRows: readonly HomeBotRow[],
  asks: ReadonlyMap<string, HomeBotAskLine>,
  places: HomeBotPlaces
): { asking: HomeBotRow[]; pinnedAsks: number } {
  const askingByKey = new Map<string, HomeBotRow>()
  let pinnedAsks = 0
  for (const row of listedRows) {
    const ask = asks.get(row.key)
    if (!ask) {
      continue
    }
    if (places.has(row.key)) {
      pinnedAsks += 1 + ask.more
    } else {
      askingByKey.set(row.key, row)
    }
  }
  const asking: HomeBotRow[] = []
  for (const key of asks.keys()) {
    const row = askingByKey.get(key)
    if (row) {
      asking.push(row)
    }
  }
  return { asking, pinnedAsks }
}

export function needsYouPreviewRows<T>(asking: readonly T[], cap = NEEDS_YOU_PREVIEW_CAP) {
  return asking.length <= cap
    ? { visible: asking, hasMore: false }
    : { visible: asking.slice(0, cap), hasMore: true }
}

export function filterNeedsYouRows(
  asking: readonly HomeBotRow[],
  asks: ReadonlyMap<string, HomeBotAskLine>,
  query: string,
  folders: readonly HomeBotFolder[]
): readonly HomeBotRow[] {
  if (query.trim() === '') {
    return asking
  }
  const found = botSearchTextMatcher(query, new Map())
  const inFolder = new Set(folders.flatMap((folder) => (found(folder.name) ? folder.keys : [])))
  return asking.filter((row) => {
    const askText = asks.get(row.key)?.text
    return (
      found(row.title) ||
      found(row.hostLabel) ||
      (askText !== undefined && found(askText)) ||
      inFolder.has(row.key)
    )
  })
}

export function needsYouReturnFocusTarget(
  askingCount: number,
  hasAllBotsHeading: boolean,
  cap = NEEDS_YOU_PREVIEW_CAP
): 'viewAll' | 'needsYouHeading' | 'allBotsHeading' | 'tabHeader' {
  if (askingCount > cap) {
    return 'viewAll'
  }
  if (askingCount > 0) {
    return 'needsYouHeading'
  }
  return hasAllBotsHeading ? 'allBotsHeading' : 'tabHeader'
}

export function needsYouCountLabels(askCount: number, botCount: number, t: Translate) {
  const title = t('agents.sections.needsYou', 'Needs you')
  const asks =
    askCount === 1
      ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
      : t('agents.sections.needYouCount_other', '{{count}} need you', { count: askCount })
  const bots = t('bots.groups.memberCount', '{{count}} bots', {
    count: botCount,
    defaultValue_one: '{{count}} bot'
  })
  return { title, asks, bots, summary: `${asks}, ${bots}` }
}
