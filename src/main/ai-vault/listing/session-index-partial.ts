import type {
  AiVaultScanIssue,
  AiVaultSession,
  AiVaultListArgs,
  AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  requestedAiVaultSessionDepth,
  truncateAiVaultListResult
} from '../../../shared/ai-vault/scanning/ai-vault-session-depth'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { isAiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { AiVaultScanIssueSchema } from '../../../shared/ai-vault/contracts/ai-vault-list-rows'
import type SyncDatabase from '../../sqlite/sync-database'
import { parseJsonObject } from '../parsing/session-json-object'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'

export type PartialCatalogQuery = Pick<
  AiVaultListArgs,
  'scopePaths' | 'scopeOnly' | 'limit' | 'unlimited'
> & {
  fullScopes: string[]
  projectScopes?: string[]
}

export function writeDirectoryIssues(
  db: SyncDatabase,
  scope: string,
  digest: string,
  body: string | null
) {
  if (body === null) {
    db.prepare('DELETE FROM view_issues WHERE scope=?').run(scope)
  } else {
    db.prepare('INSERT OR REPLACE INTO view_issues VALUES(?,?,?)').run(scope, digest, body)
  }
}

export function storedDirectorySnapshot(
  body: string | null,
  rows: AiVaultSession[],
  includeOverflow: boolean
): Pick<AiVaultListResult, 'sessions' | 'issues'> &
  Pick<SessionIndexObservation, 'sources' | 'omissions'> {
  if (body === null) {
    return { sessions: rows, issues: [] }
  }
  const stored = parseJsonObject(body)
  const count = stored?.visibleRows
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > rows.length ||
    !Array.isArray(stored?.issues) ||
    !stored.issues.length
  ) {
    throw new Error('Invalid session index diagnostics')
  }
  const issues = stored.issues.map((row) => {
    const issue = AiVaultScanIssueSchema.parse(row)
    if (!isAiVaultAgent(issue.agent)) {
      throw new Error('Invalid session index diagnostic agent')
    }
    return { ...issue, agent: issue.agent }
  })
  const sources = stored.sources
  if (
    sources !== undefined &&
    (!Array.isArray(sources) ||
      sources.length !== rows.length ||
      !sources.every(
        (n): n is number | null =>
          n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
      ))
  ) {
    throw new Error('Invalid session index source tickets')
  }
  const omissions = new Map<string, number>()
  if (stored.omissions !== undefined) {
    if (!Array.isArray(stored.omissions)) {
      throw new Error('Invalid session index omissions')
    }
    for (const pair of stored.omissions) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== 'string' ||
        typeof pair[1] !== 'number' ||
        !Number.isSafeInteger(pair[1]) ||
        pair[1] < 1
      ) {
        throw new Error('Invalid session index omission')
      }
      omissions.set(pair[0], pair[1])
    }
  }
  return { sessions: includeOverflow ? rows : rows.slice(0, count), issues, sources, omissions }
}

type RecoveredCatalog = {
  result: AiVaultListResult
  rows?: AiVaultSession[]
  sources?: Map<string, number>
  omissions?: Map<string, number>
}
export type SessionIndexObservation = {
  ticket: number
  result: AiVaultListResult
  sources?: (number | null)[]
  omissions?: Map<string, number>
}

type VerifiedRow = { row: AiVaultSession; source: number }
type RecoveryView = {
  ticket: number
  rows: Map<string, VerifiedRow>
  unavailable: (path: string) => boolean
  omissions?: Map<string, number>
  coversQuery: boolean
}

export function directorySnapshotBody(
  { result, sources, omissions }: RecoveredCatalog,
  rows: AiVaultSession[]
): string | null {
  return result.issues.length
    ? JSON.stringify({
        issues: result.issues,
        visibleRows: result.sessions.length,
        sources: rows.map((row) => sources?.get(row.id) ?? null),
        ...(omissions?.size ? { omissions: [...omissions] } : {})
      })
    : null
}

function unreadableSource(issues: AiVaultScanIssue[]): (path: string) => boolean {
  if (issues.some((issue) => issue.messageCode === 'issuesOmitted')) {
    return () => true
  }
  const denied = issues
    .filter((issue) => issue.unreadableDirectory)
    .map((issue) => createNormalizedPathInsideOrEqualMatcher(issue.path))
  return (path) => denied.some((matches) => matches(path))
}

export function recoverPartialCatalog(
  scanned: AiVaultListResult,
  scope: string,
  query: PartialCatalogQuery | undefined,
  read: (key: string) => SessionIndexObservation | null
): RecoveredCatalog {
  const directoryIssue = (issue: AiVaultScanIssue) =>
    issue.unreadableDirectory || issue.messageCode === 'issuesOmitted'
  if (!query || !scanned.issues.some(directoryIssue)) {
    return { result: scanned }
  }
  const present = new Set(scanned.sessions.map((row) => row.id))
  const unavailable = unreadableSource(scanned.issues)
  const inScope =
    query.scopeOnly && query.scopePaths?.length
      ? createAiVaultScopeCwdMatcher(query.scopePaths)
      : null
  const depth = requestedAiVaultSessionDepth(query)
  const candidates = new Map<string, string>()
  const views: RecoveryView[] = []
  for (const key of new Set([scope, ...query.fullScopes])) {
    try {
      const view = read(key)
      if (!view) {
        continue
      }
      const rows = new Map<string, VerifiedRow>()
      const unreadable = unreadableSource(view.result.issues)
      for (const [i, row] of view.result.sessions.entries()) {
        if (present.has(row.id)) {
          continue
        }
        const path = normalizeRuntimePathForComparison(row.filePath)
        if (unavailable(path)) {
          // Older partial snapshots did not distinguish carried copies from files seen by that scan.
          const source = view.sources
            ? (view.sources[i] ?? view.ticket)
            : unreadable(path)
              ? 0
              : view.ticket
          rows.set(row.id, { row, source })
          candidates.set(row.id, path)
        }
      }
      views.push({
        ticket: view.ticket,
        rows,
        unavailable: unreadable,
        omissions: view.omissions,
        // A saturated global recency window cannot disprove an older project-specific row.
        coversQuery:
          key === scope ||
          query.projectScopes?.includes(key) ||
          depth === 'unlimited' ||
          view.result.sessions.length + (view.result.hiddenRowCount ?? 0) < depth
      })
    } catch (error) {
      console.warn('[ai-vault] session index recovery candidate unreadable', error)
    }
  }
  if (!views.length) {
    return { result: scanned }
  }
  const retained: AiVaultSession[] = []
  const sources = new Map<string, number>()
  const omissions = new Map<string, number>()
  for (const [id, path] of candidates) {
    let best: VerifiedRow | undefined
    let absent = -1
    for (const view of views) {
      absent = Math.max(absent, view.omissions?.get(id) ?? -1)
      const found = view.rows.get(id)
      if (found) {
        if (!best || found.source > best.source) {
          best = found
        }
      } else if (view.coversQuery && !view.unavailable(path)) {
        absent = Math.max(absent, view.ticket)
      }
    }
    if (best && best.source > absent && (!inScope || aiVaultSessionInScope(inScope, best.row))) {
      retained.push(best.row)
      sources.set(id, best.source)
    } else if (best && best.source <= absent) {
      // Only keep negative evidence while a compatible view can still reintroduce this row.
      omissions.set(id, absent)
    }
  }
  return {
    ...projectPartialCatalog(scanned, retained, query, scanned.issues.every(directoryIssue)),
    sources,
    omissions
  }
}

function projectPartialCatalog(
  result: AiVaultListResult,
  retained: AiVaultSession[],
  query: PartialCatalogQuery,
  canStore: boolean
): RecoveredCatalog {
  if (!retained.length) {
    return { result, rows: canStore ? result.sessions : undefined }
  }
  const sessions = [...result.sessions, ...retained].sort(
    (a, b) => sessionSortTime(b) - sessionSortTime(a)
  )
  const depth = requestedAiVaultSessionDepth(query)
  const visible = truncateAiVaultListResult({ ...result, sessions }, depth, query.scopePaths)
  if (!canStore) {
    return { result: visible }
  }
  if (depth === 'unlimited' || visible.sessions.length === sessions.length) {
    return { result: visible, rows: visible.sessions }
  }
  // Keep at most one additional page so a displaced unreadable row can resurface if a newer row disappears.
  const shown = new Set(visible.sessions)
  const overflow = sessions.filter((row) => !shown.has(row)).slice(0, depth)
  return { result: visible, rows: [...visible.sessions, ...overflow] }
}
