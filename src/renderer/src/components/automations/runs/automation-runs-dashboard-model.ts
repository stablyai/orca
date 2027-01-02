import {
  getAutomationRunListedAt,
  type AutomationRun,
  type AutomationRunStatus
} from '#shared/automations/history/automation-run'
import type { AutomationRunWorkspaceRecord } from './automation-run-view-state'
import {
  getAutomationPrecheckSkipDetail,
  type AutomationPrecheckSkipDetail
} from '#shared/automations/launch/automation-precheck'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { AutomationActionNotice } from '../hosts/automation-row-action-dispatch'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import { automationRunFocusKey } from './automations-reveal-run'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatAutomationRunLabel } from './automation-run-identity-label'

export type AutomationRunsDashboardRun = AutomationRunWorkspaceRecord &
  Pick<
    AutomationRun,
    | 'id'
    | 'title'
    | 'scheduledFor'
    | 'createdAt'
    | 'rerun'
    | 'status'
    | 'trigger'
    | 'runNumber'
    | 'workspaceId'
    | 'workspaceDisplayName'
    | 'session'
    | 'occurrenceCount'
    | 'lastOccurrenceAt'
  > & {
    /** Only the spend survives projection; the full usage record stays with the host. */
    estimatedCostUsd: number | null
    hasUnpricedModels?: true
    usageKnown: boolean
    /** Only a skipped precheck that wrote to stderr has one; the full result stays with the host. */
    precheckSkipDetail: AutomationPrecheckSkipDetail | null
  }

export function projectAutomationRunsDashboardRun(run: AutomationRun): AutomationRunsDashboardRun {
  return {
    runContext: run.runContext,
    sessionKind: run.sessionKind,
    chatSessionId: run.chatSessionId,
    terminalPaneKey: run.terminalPaneKey,
    terminalPtyId: run.terminalPtyId,
    dispatchedAt: run.dispatchedAt,
    id: run.id,
    title: run.title,
    scheduledFor: run.scheduledFor,
    createdAt: run.createdAt,
    rerun: run.rerun,
    status: run.status,
    trigger: run.trigger,
    runNumber: run.runNumber,
    workspaceId: run.workspaceId,
    workspaceDisplayName: run.workspaceDisplayName,
    session: run.session,
    occurrenceCount: run.occurrenceCount,
    lastOccurrenceAt: run.lastOccurrenceAt,
    estimatedCostUsd: run.usage?.estimatedCostUsd ?? null,
    hasUnpricedModels: run.usage?.hasUnpricedModels,
    usageKnown: run.usage?.status === 'known',
    precheckSkipDetail: getAutomationPrecheckSkipDetail(run)
  }
}

type AutomationRunsScope = 'local' | 'remote'
export type AutomationRunsStatusFilter = 'all' | 'successful' | 'failed' | 'active' | 'skipped'

export type AutomationRunsFilter = {
  status: AutomationRunsStatusFilter
  hostKeys: string[]
  /** Labels of selected hosts, so a host whose last row disappeared can still be unselected. */
  selectedHostLabels?: Record<string, string>
  query: string
}

export const DEFAULT_AUTOMATION_RUNS_FILTER: AutomationRunsFilter = {
  status: 'all',
  hostKeys: [],
  query: ''
}

export type AutomationRunsDashboardEntry = {
  key: string
  hostKey: string
  searchText: string
  row: AutomationListRow
  run: AutomationRunsDashboardRun
  scope: AutomationRunsScope
}

export type AutomationRunsDashboardFailure = {
  row: AutomationListRow
  scope: AutomationRunsScope
  notice: AutomationActionNotice
}

export function getAutomationRunsHostKey(row: AutomationListRow): string {
  const authority = row.catalogRef?.authority
  const selector = row.catalogRef?.selector
  const authorityKey =
    authority?.kind === 'runtime' ? `runtime:${authority.environmentId}` : 'desktop'
  const selectorKey =
    selector?.kind === 'ssh'
      ? `ssh:${selector.targetId}`
      : selector?.kind === 'orphan'
        ? 'orphan'
        : 'self'
  return `${authorityKey}:${selectorKey}`
}

export function getAutomationRunsScope(row: AutomationListRow): AutomationRunsScope {
  const authority = row.catalogRef?.authority
  const selector = row.catalogRef?.selector
  if (authority?.kind === 'runtime' || selector?.kind === 'ssh') {
    return 'remote'
  }
  if (selector?.kind === 'self') {
    return 'local'
  }
  const runHost = parseExecutionHostId(row.automation.runContext?.hostId)
  return row.automation.executionTargetType === 'ssh' || runHost?.kind === 'runtime'
    ? 'remote'
    : 'local'
}

/** Hosts with rows first (their label wins); then selected hosts that no longer have rows. */
export function buildAutomationRunsHostOptions(
  rows: readonly AutomationListRow[],
  hostKeys: readonly string[],
  selectedHostLabels: Readonly<Record<string, string>>,
  fallbackLabel: (row: AutomationListRow) => string
): { key: string; label: string }[] {
  const options = new Map<string, string>()
  for (const row of rows) {
    options.set(getAutomationRunsHostKey(row), row.hostLabel || fallbackLabel(row))
  }
  for (const key of hostKeys) {
    if (!options.has(key)) {
      options.set(key, selectedHostLabels[key] ?? key)
    }
  }
  return [...options].map(([key, label]) => ({ key, label }))
}

// Accents fold too, so `ejecucion` finds "Ejecución"; the text and the query fold the same way.
function foldRunSearchText(text: string): string {
  return foldLatinAccents(foldSearchText(text))
}

export function buildAutomationRunsDashboardEntries(
  rows: readonly AutomationListRow[],
  runsByRowKey: ReadonlyMap<string, readonly AutomationRunsDashboardRun[]>,
  t: Translate = translate
): AutomationRunsDashboardEntry[] {
  return rows
    .flatMap((row) =>
      (runsByRowKey.get(row.key) ?? []).map((run) => ({
        key: `${row.key}:${run.id}`,
        hostKey: getAutomationRunsHostKey(row),
        // Stored titles say "run N"; the row shows the localized "Run #N" identity.
        searchText: foldRunSearchText(
          [
            row.automation.name,
            run.title,
            row.hostLabel,
            typeof run.runNumber === 'number' ? formatAutomationRunLabel(run, t) : ''
          ].join('\n')
        ),
        row,
        run,
        scope: getAutomationRunsScope(row)
      }))
    )
    .sort((left, right) => getAutomationRunListedAt(right.run) - getAutomationRunListedAt(left.run))
}

function matchesStatus(status: AutomationRunStatus, filter: AutomationRunsStatusFilter): boolean {
  if (filter === 'all') {
    return true
  }
  if (filter === 'successful') {
    return status === 'completed'
  }
  if (filter === 'failed') {
    return status === 'dispatch_failed'
  }
  if (filter === 'skipped') {
    return status.startsWith('skipped')
  }
  return status === 'pending' || status === 'dispatching' || status === 'dispatched'
}

const SEARCH_WORD_SEPARATOR = /\s+/

export function filterAutomationRunsDashboardEntries({
  entries,
  status,
  query,
  hostKeys
}: {
  entries: readonly AutomationRunsDashboardEntry[]
  status: AutomationRunsStatusFilter
  query: string
  hostKeys: readonly string[]
}): AutomationRunsDashboardEntry[] {
  const foldedQuery = foldRunSearchText(query.trim())
  // Why per word: the indexed fields have a fixed order, and a person may type them in any other.
  // Why: names macOS stores decomposed (NFD) must match a composed query, and vice versa.
  const words = foldedQuery
    ? [...new Set(foldedQuery.split(SEARCH_WORD_SEPARATOR))].map(toComposedSearchQuery)
    : []
  const selectedHosts = new Set(hostKeys)
  return entries.filter((entry) => {
    if (
      !matchesStatus(entry.run.status, status) ||
      (selectedHosts.size > 0 && !selectedHosts.has(entry.hostKey))
    ) {
      return false
    }
    if (words.length === 0) {
      return true
    }
    return words.every((word) => includesComposedSearchText(entry.searchText, word))
  })
}

/** False for a run that is not loaded: only a listed run is known to be filtered out. */
export function isAutomationRunHiddenByFilter(
  entries: readonly AutomationRunsDashboardEntry[],
  filter: AutomationRunsFilter,
  runId: string,
  runKey?: string
): boolean {
  const entry = entries.find(
    ({ row, run }) =>
      run.id === runId && (!runKey || automationRunFocusKey(row.key, run.id) === runKey)
  )
  return (
    entry !== undefined &&
    filterAutomationRunsDashboardEntries({ entries: [entry], ...filter }).length === 0
  )
}

export function countAutomationRunOutcomes(
  entries: readonly AutomationRunsDashboardEntry[],
  now: number
): { successful24h: number; failed24h: number; successful7d: number; failed7d: number } {
  const dayAgo = now - 24 * 60 * 60 * 1000
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000
  const counts = { successful24h: 0, failed24h: 0, successful7d: 0, failed7d: 0 }
  for (const entry of entries) {
    const listedAt = getAutomationRunListedAt(entry.run)
    // A clock-skewed or future-dated run has not happened inside either window yet.
    if (listedAt > now) {
      continue
    }
    const successful = entry.run.status === 'completed'
    const failed = entry.run.status === 'dispatch_failed'
    if (listedAt >= weekAgo) {
      counts.successful7d += successful ? 1 : 0
      counts.failed7d += failed ? 1 : 0
    }
    if (listedAt >= dayAgo) {
      counts.successful24h += successful ? 1 : 0
      counts.failed24h += failed ? 1 : 0
    }
  }
  return counts
}
