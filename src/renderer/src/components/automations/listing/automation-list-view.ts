import type { Automation } from '#shared/automations/automation-definition'
import { hostStableKey } from '#shared/automations/ownership/automation-owner-key'
import type { AutomationListRow } from './automation-list-row-identity'
import { runsOnChatAgent } from '../authoring/automation-bot-runs-in-chat'
import type { ExternalAutomationListEntry } from '../external/external-automation-list-entries'
import {
  getAutomationRowLastRunSnapshot,
  getExternalAutomationLastRunSnapshot,
  type AutomationLastRunSnapshot
} from './automation-list-last-run'
import type { Translate } from '../../../i18n/use-translate'
import type { AutomationListBotFilter } from '../../../store/slices/ui/automations-page-location'
import { rowOnBotHost, type AutomationListBotHost } from './automation-list-bot-host'

export type AutomationListStatusFilter = 'all' | 'enabled' | 'paused'
export type AutomationListLastRunFilter = 'all' | 'failed' | 'succeeded' | 'never'
export type AutomationListSortField = 'name' | 'lastRun'
type AutomationListSortDirection = 'asc' | 'desc'

export type AutomationListSort = {
  field: AutomationListSortField
  direction: AutomationListSortDirection
}

/** Flatten local/external rows for one sort; preserve authority-qualified row keys because bare IDs collide and determine the tie-break order. */
export type AutomationListViewItem =
  | {
      kind: 'local'
      id: string
      name: string
      /** On, with no paused bot stopping it. */
      enabled: boolean
      lastRunAt: number | null
      lastRun: AutomationLastRunSnapshot
      agentId: Automation['agentId']
      row: AutomationListRow
    }
  | {
      kind: 'external'
      id: string
      name: string
      enabled: boolean
      lastRunAt: number | null
      lastRun: AutomationLastRunSnapshot
      agentId: null
      entry: ExternalAutomationListEntry
    }

export type AutomationListFilter = {
  status: AutomationListStatusFilter
  lastRun: AutomationListLastRunFilter
  agentIds: readonly Automation['agentId'][]
  /** Catalog stable keys; empty (or absent, on older callers) means every host. */
  hostStableKeys?: readonly string[]
  /** One bot's automations, set from its Activity panel's "All N automations"; absent means any. */
  bot?: AutomationListBotFilter | null
}

export const EMPTY_AUTOMATION_LIST_FILTER: AutomationListFilter = {
  status: 'all',
  lastRun: 'all',
  agentIds: [],
  hostStableKeys: [],
  bot: null
}

/** The list as a bot's "All N automations" opens it: that bot's automations, nothing else narrowed. */
export function botListFilter(bot: AutomationListBotFilter | null): AutomationListFilter {
  return bot ? { ...EMPTY_AUTOMATION_LIST_FILTER, bot } : EMPTY_AUTOMATION_LIST_FILTER
}

function selectedHostKeys(filter: AutomationListFilter): readonly string[] {
  return filter.hostStableKeys ?? []
}

export function isAutomationListFilterActive(filter: AutomationListFilter): boolean {
  return (
    filter.status !== 'all' ||
    filter.lastRun !== 'all' ||
    filter.agentIds.length > 0 ||
    selectedHostKeys(filter).length > 0 ||
    Boolean(filter.bot)
  )
}

export function countAutomationListFilters(filter: AutomationListFilter): number {
  return (
    (filter.status !== 'all' ? 1 : 0) +
    (filter.lastRun !== 'all' ? 1 : 0) +
    (filter.agentIds.length > 0 ? 1 : 0) +
    (selectedHostKeys(filter).length > 0 ? 1 : 0) +
    (filter.bot ? 1 : 0)
  )
}

function defaultAutomationListSortDirection(
  field: AutomationListSortField
): AutomationListSortDirection {
  return field === 'lastRun' ? 'desc' : 'asc'
}

export function nextAutomationListSort(
  current: AutomationListSort | null,
  field: AutomationListSortField
): AutomationListSort {
  if (current?.field !== field) {
    return { field, direction: defaultAutomationListSortDirection(field) }
  }
  return {
    field,
    direction: current.direction === 'asc' ? 'desc' : 'asc'
  }
}

function matchesStatusFilter(enabled: boolean, filter: AutomationListStatusFilter): boolean {
  if (filter === 'all') {
    return true
  }
  return filter === 'enabled' ? enabled : !enabled
}

function matchesLastRunFilter(
  snapshot: AutomationLastRunSnapshot,
  filter: AutomationListLastRunFilter
): boolean {
  if (filter === 'all') {
    return true
  }
  return snapshot.tone === filter
}

/** Flattens the two rendered collections into one sortable list, preserving row identity. */
export function buildAutomationListViewItems(
  {
    rows,
    externalEntries
  }: {
    rows: readonly AutomationListRow[]
    externalEntries: readonly ExternalAutomationListEntry[]
  },
  t?: Translate
): AutomationListViewItem[] {
  const locals: AutomationListViewItem[] = rows.map((row) => {
    // Why: the same snapshot the row cell renders, so the sort matches the column.
    const lastRun = getAutomationRowLastRunSnapshot(row, t)
    return {
      kind: 'local',
      id: row.key,
      name: row.automation.name,
      enabled: row.automation.enabled && !row.pausedBot,
      lastRunAt: lastRun.at,
      lastRun,
      agentId: row.automation.agentId,
      row
    }
  })
  const externals: AutomationListViewItem[] = externalEntries.map((entry) => {
    const lastRun = getExternalAutomationLastRunSnapshot(entry.job, t)
    return {
      kind: 'external',
      id: entry.key,
      name: entry.job.name,
      enabled: entry.job.enabled,
      lastRunAt: lastRun.at,
      lastRun,
      agentId: null,
      entry
    }
  })
  return [...locals, ...externals]
}

/** A pre-catalog row names no host, so a host filter (which implies a hydrated catalog) excludes it. */
function matchesHostFilter(hostKey: string | null, keys: readonly string[]): boolean {
  return keys.length === 0 || (hostKey !== null && keys.includes(hostKey))
}

/** External jobs live on their listing scope's host, mirrored into the same stable-key space. */
function externalEntryHostStableKey(entry: ExternalAutomationListEntry): string {
  const owner = entry.scope.owner
  return hostStableKey({
    authority:
      owner.authority.kind === 'runtime'
        ? { kind: 'runtime', environmentId: owner.authority.environmentId }
        : { kind: 'desktop' },
    selector:
      owner.selector.kind === 'ssh'
        ? { kind: 'ssh', targetId: owner.selector.targetId }
        : { kind: 'self' }
  })
}

/** Waits run once and are listed in their bot's sidebar, never with automations — unless their
 *  delivery failed (or a manual rerun is in progress), in which case they stay listed with their
 *  run history so they can be inspected and rerun. */
export function listedAutomationRows(
  rows: readonly AutomationListRow[]
): readonly AutomationListRow[] {
  return rows.some((row) => row.automation.once)
    ? rows.filter((row) => !row.automation.once || row.usageSummary?.onceRetained === true)
    : rows
}

/** Keep non-wait automations plus retained one-time waits (`onceRetained === true`) so refresh and
 *  pending deep-link lookups find failed or rerunning waits while hiding healthy waits. */
export function listedAutomationsFromResult(result: {
  automations: readonly Automation[]
  items?: readonly {
    automationId: string
    usageSummary?: { onceRetained?: boolean } | null
  }[]
}): Automation[] {
  const retainedOnceIds = new Set(
    (result.items ?? [])
      .filter((item) => item.usageSummary?.onceRetained === true)
      .map((item) => item.automationId)
  )
  return result.automations.filter(
    (automation) => !automation.once || retainedOnceIds.has(automation.id)
  )
}

/** Resolve a pending automation link against the refreshed list or a matching visible catalog row,
 *  allowing retained one-time waits while keeping healthy waits out of the Automations page. */
export function findPendingNavigationAutomation(
  automationId: string,
  automations: readonly Automation[],
  pendingRow: Pick<AutomationListRow, 'automation' | 'usageSummary'> | undefined
): Automation | undefined {
  const fromList = automations.find((automation) => automation.id === automationId)
  if (fromList) {
    return fromList
  }
  if (
    pendingRow &&
    pendingRow.automation.id === automationId &&
    (!pendingRow.automation.once || pendingRow.usageSummary?.onceRetained === true)
  ) {
    return pendingRow.automation
  }
  return undefined
}

/** The attribute filter over catalog rows; identity-stable when the filter is inactive. A bot filter
 *  matches only on `botHost`, the catalog authority of the bot's host: another host may reuse its key. */
export function filterAutomationListRows(
  rows: readonly AutomationListRow[],
  filter: AutomationListFilter,
  { t, botHost = null }: { t?: Translate; botHost?: AutomationListBotHost | null } = {}
): readonly AutomationListRow[] {
  if (!isAutomationListFilterActive(filter)) {
    return rows
  }
  const hostKeys = selectedHostKeys(filter)
  const bot = filter.bot
  return rows.filter(
    (row) =>
      matchesHostFilter(row.catalogRef ? hostStableKey(row.catalogRef) : null, hostKeys) &&
      matchesStatusFilter(row.automation.enabled && !row.pausedBot, filter.status) &&
      matchesLastRunFilter(getAutomationRowLastRunSnapshot(row, t), filter.lastRun) &&
      (filter.agentIds.length === 0 ||
        (!runsOnChatAgent(row.automation) && filter.agentIds.includes(row.automation.agentId))) &&
      (!bot ||
        (row.automation.workspaceId === bot.workspaceId &&
          botHost !== null &&
          rowOnBotHost(row, botHost)))
  )
}

/** External jobs have no Orca agent or bot, so an agent or bot filter excludes them. */
export function filterExternalAutomationListEntries(
  entries: readonly ExternalAutomationListEntry[],
  filter: AutomationListFilter,
  t?: Translate
): readonly ExternalAutomationListEntry[] {
  if (!isAutomationListFilterActive(filter)) {
    return entries
  }
  if (filter.agentIds.length > 0 || filter.bot) {
    return []
  }
  const hostKeys = selectedHostKeys(filter)
  return entries.filter(
    (entry) =>
      matchesHostFilter(externalEntryHostStableKey(entry), hostKeys) &&
      matchesStatusFilter(entry.job.enabled, filter.status) &&
      matchesLastRunFilter(getExternalAutomationLastRunSnapshot(entry.job, t), filter.lastRun)
  )
}

/** Take locale explicitly so memoized callers can declare collation changes as dependencies. */
export function sortAutomationListViewItems(
  items: readonly AutomationListViewItem[],
  sort: AutomationListSort | null,
  locale: string
): AutomationListViewItem[] {
  if (!sort || items.length < 2) {
    return [...items]
  }
  const next = [...items]
  const compareNames =
    sort.field === 'name' ? new Intl.Collator(locale, { sensitivity: 'base' }).compare : null
  next.sort((left, right) => {
    const compared = compareNames
      ? compareNames(left.name, right.name)
      : (left.lastRunAt ?? 0) - (right.lastRunAt ?? 0)
    if (compared !== 0) {
      return sort.direction === 'asc' ? compared : -compared
    }
    return left.id.localeCompare(right.id)
  })
  return next
}
