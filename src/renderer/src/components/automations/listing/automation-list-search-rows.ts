import { getAutomationRunRepoId } from '#shared/automations/history/automation-run-identity'
import type { Automation } from '#shared/automations/automation-definition'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'
import type { Repo } from '#shared/repository/repo-types'
import { toComposedSearchQuery } from '#shared/quick-open/quick-open-path-search'
import { getRepoRowsBehindMap } from '@/store/repos/repository-catalog-index'
import {
  automationProjectName,
  automationRepoForRow,
  type AutomationListRow
} from './automation-list-row-identity'
import { automationAgentLabel } from '../authoring/automation-bot-runs-in-chat'
import { automationRowExecutionHostId } from './automation-list-agent-filter'
import {
  automationListSearchIndexMatches,
  buildAutomationListSearchFingerprint,
  buildAutomationListSearchIndex,
  buildAutomationProjectSearchText,
  type AutomationListSearchFields,
  type AutomationListSearchIndex
} from './automation-list-search'
import { getExternalProviderLabel } from '../external/external-automation-display'
import type { ExternalAutomationListEntry } from '../external/external-automation-list-entries'

const SEARCH_WORD_SEPARATOR = /\s+/

/** Row identity is the authority-qualified row key / external key, so reorders invalidate the index. */
export type AutomationListSearchRowSource = {
  key: string
  fields: AutomationListSearchFields
}

export type AutomationListSearchRow = {
  key: string
  index: AutomationListSearchIndex
}

/** Only display names are read; the map accepts the page's worktree map as-is. */
export type AutomationWorkspaceNameLookup = ReadonlyMap<string, { displayName?: string | null }>

type AutomationSearchRowContext = {
  repos: readonly Repo[]
  repoMap: ReadonlyMap<string, Repo>
  worktreeMap?: AutomationWorkspaceNameLookup
  needsMigration?: (row: AutomationListRow) => boolean
}

function buildAutomationWorkspaceSearchText(
  automation: Automation,
  worktreeMap: AutomationWorkspaceNameLookup | undefined
): string {
  // Why: a per-run automation has no workspace yet, so its base ref is the only durable term.
  if (automation.workspaceMode === 'new_per_run') {
    return automation.baseBranch ?? ''
  }
  if (!automation.workspaceId) {
    return ''
  }
  return worktreeMap?.get(automation.workspaceId)?.displayName ?? ''
}

export function buildAutomationSearchFields(
  row: AutomationListRow,
  context: AutomationSearchRowContext
): AutomationListSearchFields {
  const { automation } = row
  // The same project ID can belong to several hosts. Resolve it as the Project cell does.
  const candidates = getRepoRowsBehindMap(context.repoMap, getAutomationRunRepoId(automation))
  const repo = automationRepoForRow(row, candidates)
  return {
    name: automation.name,
    project: buildAutomationProjectSearchText({
      displayName: automationProjectName(
        automation,
        repo,
        context.repos,
        !!context.needsMigration?.(row)
      ),
      path: repo?.path
    }),
    workspace: buildAutomationWorkspaceSearchText(automation, context.worktreeMap),
    agent: automationAgentLabel(automation, automationRowExecutionHostId(row)),
    // Use the row’s own host; bare-ID lookup would give colliding authorities the same search label.
    host: row.hostLabel,
    prompt: automation.prompt
  }
}

function buildExternalAutomationSearchFields(
  entry: ExternalAutomationListEntry
): AutomationListSearchFields {
  return {
    name: entry.job.name,
    project: entry.job.workdir ?? '',
    workspace: '',
    // Why: an external job runs under its manager, so the provider is the closest agent term.
    agent: getExternalProviderLabel(entry.manager),
    host: entry.manager.targetLabel,
    prompt: entry.job.prompt ?? entry.job.promptPreview ?? ''
  }
}

export function buildAutomationSearchRowSources(
  rows: readonly AutomationListRow[],
  context: AutomationSearchRowContext
): AutomationListSearchRowSource[] {
  return rows.map((row) => ({
    key: row.key,
    fields: buildAutomationSearchFields(row, context)
  }))
}

export function buildExternalAutomationSearchRowSources(
  entries: readonly ExternalAutomationListEntry[]
): AutomationListSearchRowSource[] {
  return entries.map((entry) => ({
    key: entry.key,
    fields: buildExternalAutomationSearchFields(entry)
  }))
}

/** Single pass over the changed row set; the only place indexes are built. */
export function buildAutomationListSearchRows(
  sources: readonly AutomationListSearchRowSource[]
): AutomationListSearchRow[] {
  return sources.map((source) => ({
    key: source.key,
    index: buildAutomationListSearchIndex(source.fields)
  }))
}

/** Single pass over prebuilt indexes; no indexing work per keystroke. */
export function matchAutomationListSearchRowKeys(
  rows: readonly AutomationListSearchRow[],
  activeQuery: string
): string[] {
  // Why: project paths and workspace names macOS stores decomposed (NFD) must match a composed query.
  const words = activeQuery
    .split(SEARCH_WORD_SEPARATOR)
    .map((word) => toComposedSearchQuery(foldLatinAccents(foldSearchText(word))))
  const keys: string[] = []
  for (const row of rows) {
    if (words.every((word) => automationListSearchIndexMatches(row.index, word))) {
      keys.push(row.key)
    }
  }
  return keys
}

/** Rebuild gate: identical content across a refresh tick keeps the existing indexes. */
export function buildAutomationListSearchRowFingerprint(
  sources: readonly AutomationListSearchRowSource[]
): string {
  return buildAutomationListSearchFingerprint(
    sources.map((source) => source.fields),
    sources.map((source) => source.key)
  )
}
