import type { Bot } from '../../../../../../shared/bot-types'
import { isBotHomeTab } from '../../../../../../shared/bots/chats/bot-home-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

/** Keep the stored order inside each run. Most strips already have a pinned prefix. */
export function pinnedFirst<T>(items: T[], pinned: (item: T) => boolean): T[] {
  let ordinary = false
  for (const item of items) {
    if (!pinned(item)) {
      ordinary = true
    } else if (ordinary) {
      return items.filter(pinned).concat(items.filter((entry) => !pinned(entry)))
    }
  }
  return items
}

type HomeCandidate = Pick<
  Tab,
  'id' | 'contentType' | 'entityId' | 'executionHostId' | 'isPreview' | 'isPinned'
>
/** The bot whose page holds a tab on `hostId`; each tab is asked for its own host, so mixed hosts never cross. */
export type HomeBotLookup = (hostId: Tab['executionHostId']) => Pick<Bot, 'chatSessionId'> | null

/** The bot's Home among `tabs` (in drawn order) wherever it sits: a published tab outranks a preview, then the first drawn. */
export function findBotHomeTab<T extends HomeCandidate>(
  tabs: readonly T[],
  homeBotFor: HomeBotLookup
): T | null {
  let preview: T | null = null
  for (const tab of tabs) {
    if (
      tab.contentType !== 'agent-session' ||
      !isBotHomeTab(tab, homeBotFor(tab.executionHostId))
    ) {
      continue
    }
    if (tab.isPreview !== true) {
      return tab
    }
    preview ??= tab
  }
  return preview
}

/** `items` with the pinned Home first; the same array when it already leads or nothing is pinned. */
export function withPinnedHomeFirst<T>(
  items: T[],
  pinnedHomeId: string | null,
  idOf: (item: T) => string
): T[] {
  if (pinnedHomeId === null) {
    return items
  }
  const index = items.findIndex((item) => idOf(item) === pinnedHomeId)
  if (index <= 0) {
    return items
  }
  return [items[index]!, ...items.slice(0, index), ...items.slice(index + 1)]
}

/** A group's unified tab ids in the order the tab bar shows them: the bot's Home first, as shortcuts and drops count. */
export function withBotHomeFirstTabIds(
  orderedIds: string[],
  groupTabs: readonly HomeCandidate[],
  homeBotFor: HomeBotLookup | null,
  lookup?: ReadonlyMap<string, HomeCandidate>
): string[] {
  if (homeBotFor === null && !groupTabs.some((tab) => tab.isPinned)) {
    return orderedIds
  }
  const byId = lookup ?? new Map(groupTabs.map((tab) => [tab.id, tab]))
  const order = pinnedFirst(orderedIds, (id) => !!byId.get(id)?.isPinned)
  if (!homeBotFor) {
    return order
  }
  const drawnTabs = order.flatMap((id) => byId.get(id) ?? [])
  return withPinnedHomeFirst(order, findBotHomeTab(drawnTabs, homeBotFor)?.id ?? null, (id) => id)
}
