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
): Pick<AiVaultListResult, 'sessions' | 'issues'> {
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
  return { sessions: includeOverflow ? rows : rows.slice(0, count), issues }
}

type RecoveredCatalog = { result: AiVaultListResult; rows?: AiVaultSession[] }

export function recoverPartialCatalog(
  scanned: AiVaultListResult,
  scope: string,
  query: PartialCatalogQuery | undefined,
  read: (key: string) => AiVaultListResult | null
): RecoveredCatalog {
  const directoryIssue = (issue: AiVaultScanIssue) =>
    issue.unreadableDirectory || issue.messageCode === 'issuesOmitted'
  if (!query || !scanned.issues.some(directoryIssue)) {
    return { result: scanned }
  }
  // Other diagnostics can represent providers whose incomplete rows cannot be located by directory.
  const canStore = scanned.issues.every(directoryIssue)
  for (const key of [scope, ...query.fullScopes]) {
    const previous = read(key)
    if (previous) {
      return carryUnreadableSessionDirectories(scanned, previous, query, canStore)
    }
  }
  return { result: scanned }
}

function carryUnreadableSessionDirectories(
  result: AiVaultListResult,
  previous: AiVaultListResult,
  query: PartialCatalogQuery,
  canStore: boolean
): RecoveredCatalog {
  const omitted = result.issues.some((issue) => issue.messageCode === 'issuesOmitted')
  const denied = result.issues
    .filter((issue) => issue.unreadableDirectory)
    .map((issue) => createNormalizedPathInsideOrEqualMatcher(issue.path))
  const present = new Set(result.sessions.map((row) => row.id))
  const inScope =
    query.scopeOnly && query.scopePaths?.length
      ? createAiVaultScopeCwdMatcher(query.scopePaths)
      : null
  const retained = previous.sessions.filter((row) => {
    if (present.has(row.id) || (inScope && !aiVaultSessionInScope(inScope, row))) {
      return false
    }
    const path = normalizeRuntimePathForComparison(row.filePath)
    return omitted || denied.some((matches) => matches(path))
  })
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
