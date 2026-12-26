import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import { isOpenBotItemStatus, type BotItem, type BotItemStatus } from '#shared/bots/items/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  addDaysToDateKey,
  formatDateKey,
  formatTimeHm,
  isDateKeyWithinRange,
  type CalendarViewFilter
} from './calendar-todo-model'

export type CalendarBotEntryKind = 'automation' | 'bot-item'
export type CalendarBotEntryStatus = 'enabled' | 'paused' | BotItemStatus

export type CalendarAutomationSourceTarget =
  | { kind: 'local' }
  | { kind: 'environment'; environmentId: string }

export type CalendarBotEntry = {
  id: string
  kind: CalendarBotEntryKind
  title: string
  dateKey: string
  timeLabel: string | null
  sortTimestamp: number
  botName: string
  botId: string | null
  hostId: ExecutionHostId
  status: CalendarBotEntryStatus
  summary: string
  automationId?: string
  isOneShotWait?: boolean
  itemNumber?: number
  rrule?: string
}

type CalendarBotNameRef = Pick<Bot, 'id' | 'name'> & { hostId?: ExecutionHostId }

function buildBotDisplayNameLookups(bots: readonly CalendarBotNameRef[]): {
  byHostAndId: Map<string, string>
  byId: Map<string, string>
} {
  const byHostAndId = new Map<string, string>()
  const byId = new Map<string, string>()
  for (const bot of bots) {
    const trimmed = bot.name.trim()
    if (!trimmed) {
      continue
    }
    byId.set(bot.id, trimmed)
    if (bot.hostId) {
      byHostAndId.set(`${bot.hostId}:${bot.id}`, trimmed)
    }
  }
  return { byHostAndId, byId }
}

function resolveAutomationHostId(
  automation: Pick<Automation, 'runContext'>,
  sourceTarget?: CalendarAutomationSourceTarget | null
): ExecutionHostId {
  // Preserve the remote listing authority even when runContext is null or names the remote's local host.
  if (sourceTarget?.kind === 'environment') {
    return toRuntimeExecutionHostId(sourceTarget.environmentId)
  }
  return automation.runContext?.hostId ?? LOCAL_EXECUTION_HOST_ID
}

export type CalendarAutomationSource = Pick<
  Automation,
  'id' | 'name' | 'prompt' | 'enabled' | 'nextRunAt' | 'once' | 'createdBy' | 'runContext' | 'rrule'
> & {
  bot?: Pick<NonNullable<Automation['bot']>, 'botId'>
}

export type CalendarBotItemSource = Pick<
  BotItem,
  | 'uid'
  | 'number'
  | 'owner'
  | 'title'
  | 'description'
  | 'status'
  | 'snoozedUntil'
  | 'lastActivityAt'
  | 'createdAt'
> & {
  descriptionSnippet?: string | null
  question?: Pick<NonNullable<BotItem['question']>, 'gist'> | null
  wait?: Pick<NonNullable<BotItem['wait']>, 'text'> | null
}

export function mapAutomationsToCalendarEntries(
  automations: readonly CalendarAutomationSource[],
  bots: readonly CalendarBotNameRef[],
  fallbackBotLabel: string,
  sourceTarget?: CalendarAutomationSourceTarget | null
): CalendarBotEntry[] {
  const { byHostAndId, byId } = buildBotDisplayNameLookups(bots)
  const entries: CalendarBotEntry[] = []

  for (const automation of automations) {
    const nextTimestamp =
      Number.isFinite(automation.nextRunAt) && automation.nextRunAt > 0
        ? automation.nextRunAt
        : automation.once?.by && Number.isFinite(automation.once.by) && automation.once.by > 0
          ? automation.once.by
          : null
    if (nextTimestamp === null) {
      continue
    }
    const scheduledAt = new Date(nextTimestamp)
    const botId = automation.bot?.botId ?? null
    const hostId = resolveAutomationHostId(automation, sourceTarget)
    const resolvedBotName =
      (botId ? (byHostAndId.get(`${hostId}:${botId}`) ?? byId.get(botId)) : undefined) ??
      automation.createdBy?.name ??
      fallbackBotLabel
    const isOneShotWait = Boolean(automation.once)
    entries.push({
      id: `automation:${hostId}:${automation.id}`,
      kind: 'automation',
      title: automation.name.trim() || automation.id,
      dateKey: formatDateKey(scheduledAt),
      timeLabel: formatTimeHm(scheduledAt),
      sortTimestamp: nextTimestamp,
      botName: resolvedBotName,
      botId,
      hostId,
      status: automation.enabled ? 'enabled' : 'paused',
      summary: automation.prompt.trim(),
      automationId: automation.id,
      ...(isOneShotWait ? { isOneShotWait: true } : {}),
      rrule: automation.rrule
    })
  }

  return entries
}

export function mapBotItemsToCalendarEntries(
  items: readonly CalendarBotItemSource[],
  bot: Pick<Bot, 'id' | 'name'> & { hostId: ExecutionHostId },
  fallbackBotLabel: string
): CalendarBotEntry[] {
  const entries: CalendarBotEntry[] = []
  const botName = bot.name.trim() || fallbackBotLabel

  for (const item of items) {
    if (!isOpenBotItemStatus(item.status)) {
      continue
    }
    const anchorTimestamp =
      item.snoozedUntil && item.snoozedUntil > 0
        ? item.snoozedUntil
        : item.lastActivityAt > 0
          ? item.lastActivityAt
          : item.createdAt
    const anchorDate = new Date(anchorTimestamp)
    const summary =
      [
        item.question?.gist?.trim(),
        item.wait?.text?.trim(),
        item.description?.trim(),
        item.descriptionSnippet?.trim()
      ].find((part): part is string => Boolean(part)) ?? ''

    entries.push({
      id: `bot-item:${bot.hostId}:${bot.id}:${item.uid}`,
      kind: 'bot-item',
      title: item.title.trim() || `#${item.number}`,
      dateKey: formatDateKey(anchorDate),
      timeLabel: formatTimeHm(anchorDate),
      sortTimestamp: anchorTimestamp,
      botName: item.owner.name?.trim() || botName,
      botId: bot.id,
      hostId: bot.hostId,
      status: item.status,
      summary,
      itemNumber: item.number
    })
  }

  return entries
}

export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
  isCancelled?: () => boolean
): Promise<R[]> {
  if (items.length === 0) {
    return []
  }
  const concurrency = Math.max(1, Math.min(limit, items.length))
  const results: R[] = []
  let nextIndex = 0
  const runners = Array.from({ length: concurrency }, async () => {
    while (nextIndex < items.length) {
      if (isCancelled?.()) {
        return
      }
      const current = nextIndex
      nextIndex += 1
      results[current] = await worker(items[current]!)
    }
  })
  await Promise.all(runners)
  return results
}

export function sortCalendarBotEntries(entries: readonly CalendarBotEntry[]): CalendarBotEntry[] {
  return [...entries].sort((left, right) => {
    if (left.dateKey !== right.dateKey) {
      return left.dateKey.localeCompare(right.dateKey)
    }
    if (left.sortTimestamp !== right.sortTimestamp) {
      return left.sortTimestamp - right.sortTimestamp
    }
    return left.title.localeCompare(right.title)
  })
}

export function filterBotEntriesForView(
  entries: readonly CalendarBotEntry[],
  viewFilter: CalendarViewFilter,
  selectedDate: string,
  todayKey: string
): CalendarBotEntry[] {
  if (viewFilter === 'completed') {
    return []
  }
  const nextSevenEnd = addDaysToDateKey(todayKey, 6)
  const matched = entries.filter((entry) => {
    switch (viewFilter) {
      case 'selected-date':
        return entry.dateKey === selectedDate
      case 'today':
        return entry.dateKey === todayKey
      case 'next-7-days':
        return isDateKeyWithinRange(entry.dateKey, todayKey, nextSevenEnd)
      case 'all-open':
        return entry.status !== 'done' && entry.status !== 'canceled'
    }
  })
  return sortCalendarBotEntries(matched)
}
