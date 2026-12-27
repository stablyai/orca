import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultListResult,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type { ExecutionHostId, ExecutionHostScope } from '#shared/execution-host/execution-host'
import type { AiVaultSessionLimit } from './ai-vault-session-limit'

// A retired title still occupies its host's rank until a rescan replaces that scope.
export type TitleSlot =
  | AiVaultSession
  | Pick<AiVaultSession, 'executionHostId' | 'cwd' | 'cwdAliases' | 'filePath'>

export function retireTitle(slot: TitleSlot): TitleSlot {
  const { executionHostId, cwd, cwdAliases, filePath } = slot
  return { executionHostId, cwd, cwdAliases, filePath }
}

export type CachedSessionResult = {
  executionHostScope: ExecutionHostScope
  limit: AiVaultSessionLimit
  result: AiVaultListResult
  /** Outdated by a rescan or a chat link change: shown while refreshing, never reused as current. */
  stale: boolean
  /** Only an untruncated refresh can rule out absent rows. [] denotes the whole host. */
  refresh?: { paths: readonly string[]; scans: AiVaultListResult['remoteScanIds'] }
  /** A deletion or partial refresh leaves other titles valid, but the list needs a rescan. */
  incomplete?: boolean
  /** A partial scan can supersede some titles without changing the list History reads. */
  titleSessions?: readonly TitleSlot[]
  /** A rescan of one host supersedes only its titles in an older combined list. */
  rescannedHosts?: Set<ExecutionHostId>
}

export type TitleChats = Map<ExecutionHostId, Map<string, AiVaultSession>>

export function indexTitleChat(chats: TitleChats, session: AiVaultSession): void {
  const { executionHostId: id, structuredSession: chat } = session
  let rows = chats.get(id)
  if (!rows) {
    rows = new Map()
    chats.set(id, rows)
  }
  if (chat) {
    rows.set(chat.sessionId, session)
  }
}

export function sameTitle(a: AiVaultSession, b: AiVaultSession): boolean {
  return a.title === b.title && sameSource(a, b)
}

function sameSource(a: AiVaultSession, b: AiVaultSession): boolean {
  return (
    a.id === b.id &&
    a.cwd === b.cwd &&
    a.agent === b.agent &&
    a.structuredSession?.agent === b.structuredSession?.agent &&
    a.structuredSession?.workspaceId === b.structuredSession?.workspaceId
  )
}

export function completeList({
  result,
  limit
}: Pick<CachedSessionResult, 'result' | 'limit'>): boolean {
  return limit === 'unlimited' || result.sessions.length + (result.hiddenRowCount ?? 0) < limit
}

export function unavailableTitleHosts({
  executionHostScope: host,
  result
}: Pick<CachedSessionResult, 'executionHostScope' | 'result'>) {
  const failed = new Set<ExecutionHostScope>()
  if (result.wslReaderPreparing) {
    failed.add(host === 'all' ? 'local' : host)
  }
  for (const issue of result.issues) {
    if (issue.kind !== 'notice' && issue.messageCode !== 'scopePathsTruncated') {
      failed.add(host === 'all' ? (issue.executionHostId ?? host) : host)
    }
  }
  return failed
}

type Projection = {
  titles: TitleChats
  coversMissing: (session: AiVaultSession) => boolean
}

function projection(entry: CachedSessionResult, sameKey: boolean): Projection {
  const titles: TitleChats = new Map()
  // A confirmed hit below the full list's search cutoff still counts in a narrower list.
  for (const row of entry.titleSessions ?? entry.result.sessions) {
    if ('id' in row) {
      indexTitleChat(titles, row)
    }
  }
  if (sameKey) {
    // Replaying a deeper slice of the same scan can expose rows the previous slice never saw.
    const seen: TitleChats = new Map()
    for (const row of entry.result.sessions) {
      indexTitleChat(seen, row)
    }
    return {
      titles,
      coversMissing: ({ executionHostId, structuredSession }) =>
        !!structuredSession && !!seen.get(executionHostId)?.has(structuredSession.sessionId)
    }
  }
  const scope = entry.refresh?.paths
  const failed = unavailableTitleHosts(entry)
  const match = scope?.length
    ? createAiVaultScopeCwdMatcher(scope.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT))
    : undefined
  const coversMissing = (session: AiVaultSession) => {
    const id = session.executionHostId
    return (
      !!scope &&
      entry.refresh?.scans?.[id] === entry.result.remoteScanIds?.[id] &&
      !failed.has(id) &&
      !failed.has('all') &&
      completeList(entry) &&
      (!match || aiVaultSessionInScope(match, session))
    )
  }
  return { titles, coversMissing }
}

function newerProjections(
  host: ExecutionHostId,
  result: AiVaultListResult,
  previous: CachedSessionResult | undefined,
  entries: Map<CachedSessionResult, Projection | undefined>
): Projection[] {
  const scan = result.remoteScanIds?.[host]
  const newer: { order: number; view: Projection }[] = []
  for (const [entry, cached] of entries) {
    if (
      entry.stale ||
      entry.rescannedHosts?.has(host) ||
      (entry.executionHostScope !== 'all' && entry.executionHostScope !== host)
    ) {
      continue
    }
    const other = entry.result.remoteScanIds?.[host]
    let order: number
    if (scan !== undefined && other !== undefined) {
      if (other < scan || (other === scan && entry !== previous)) {
        continue
      }
      order = other
    } else if (
      result.fingerprint &&
      result.fingerprint === previous?.result.fingerprint &&
      result.scannedAt === previous.result.scannedAt &&
      entry.result.scannedAt > result.scannedAt
    ) {
      // Older, unversioned single-host responses identify a replay by fingerprint and scan time.
      order = Date.parse(entry.result.scannedAt)
    } else {
      continue
    }
    const view = cached ?? projection(entry, entry === previous)
    entries.set(entry, view)
    newer.push({ order, view })
  }
  return newer.sort((a, b) => b.order - a.order).map(({ view }) => view)
}

function currentTitle(session: AiVaultSession, newer: Projection[]): AiVaultSession | undefined {
  const chat = session.structuredSession
  if (!chat) {
    return session
  }
  for (const source of newer) {
    const current = source.titles.get(session.executionHostId)?.get(chat.sessionId)
    if (!current) {
      if (source.coversMissing(session)) {
        return
      }
      continue
    }
    if (session.hostPairingRevision !== current.hostPairingRevision) {
      continue
    }
    // Borrow by reference so eviction of the newer scope cannot bring the old title back.
    return sameSource(session, current) ? current : undefined
  }
  return session
}

/** Reconcile title search only. History and its conditional requests retain the exact reply. */
export function incomingTitles(
  result: AiVaultListResult,
  previous: CachedSessionResult | undefined,
  cached: Iterable<CachedSessionResult>
): TitleSlot[] {
  if (!result.remoteScanIds && !result.fingerprint) {
    return result.sessions
  }
  const entries = new Map<CachedSessionResult, Projection | undefined>()
  for (const entry of cached) {
    entries.set(entry, undefined)
  }
  if (previous?.titleSessions) {
    entries.set(previous, undefined)
  }
  const byHost = new Map<ExecutionHostId, Projection[]>()
  let projected: TitleSlot[] | undefined
  for (let i = 0; i < result.sessions.length; i++) {
    const session = result.sessions[i]
    const host = session.executionHostId
    let row: AiVaultSession | undefined = session
    if (host !== 'local' && session.structuredSession) {
      let newer = byHost.get(host)
      if (!newer) {
        newer = newerProjections(host, result, previous, entries)
        byHost.set(host, newer)
      }
      row = currentTitle(session, newer)
    }
    if (row !== session) {
      projected ??= result.sessions.slice(0, i)
    }
    projected?.push(row ?? retireTitle(session))
  }
  return projected ?? result.sessions
}
