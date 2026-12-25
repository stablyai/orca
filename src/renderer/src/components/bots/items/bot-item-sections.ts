import type { CustomStatus } from '../../../../../shared/bots/items/bot-item-custom-status'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_GROUP_IDS,
  type BotItemGroupId,
  type BotItemGroups
} from '../../../../../shared/bots/bot-item-groups'
import { formatBotItemNumber, type BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemsListMembers } from './bot-items-list-owner'

export type CustomSection = { key: string; name: string; status?: CustomStatus }
type Section = { id: BotItemGroupId; items: BotItem[]; custom?: CustomSection }

// Keep snoozes and search results in their existing groups. Custom keys belong to one bot.
export function itemSections(groups: BotItemGroups, bot: Bot | BotItemsListMembers): Section[] {
  const sections: Section[] = []
  for (const id of BOT_ITEM_GROUP_IDS) {
    const items = groups[id]
    if (id !== 'planned' || !items.some((item) => item.customStatus)) {
      sections.push({ id, items })
      continue
    }
    const planned: BotItem[] = []
    const buckets = new Map<string, Section>()
    const owners = new Map<string, Bot>()
    for (const item of items) {
      if (!item.customStatus) {
        planned.push(item)
        continue
      }
      const owner = 'botOf' in bot ? bot.botOf(item) : bot
      const ref = JSON.stringify([owner.hostId, owner.id])
      owners.set(ref, owner)
      const key = ref + item.customStatus
      let bucket = buckets.get(key)
      if (!bucket) {
        const status = owner.itemStatuses?.find((s) => s.key === item.customStatus)
        const title = status?.name ?? item.customStatus
        bucket = {
          id,
          items: [],
          custom: { key, status, name: 'botOf' in bot ? `${owner.name} · ${title}` : title }
        }
        buckets.set(key, bucket)
      }
      bucket.items.push(item)
    }
    for (const [ref, owner] of owners) {
      for (const status of owner.itemStatuses ?? []) {
        const key = ref + status.key
        const bucket = buckets.get(key)
        if (bucket) {
          sections.push(bucket)
          buckets.delete(key)
        }
      }
    }
    sections.push(...buckets.values(), { id, items: planned })
  }
  return sections
}

export function itemNumberColumn(
  items: readonly BotItem[]
): React.CSSProperties & { '--bot-item-number-chars': number } {
  return {
    '--bot-item-number-chars': items.reduce(
      (widest, item) => Math.max(widest, formatBotItemNumber(item.number).length),
      0
    )
  }
}
