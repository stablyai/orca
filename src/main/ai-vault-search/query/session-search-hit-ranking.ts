import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  AI_VAULT_TITLE_FIT,
  closerAiVaultTitleFit,
  type AiVaultTitleFit
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import { isCollapsibleContentHash } from '../storage/session-search-content-hash'
import type { SessionSearchHit, SessionSearchSort } from './session-search-engine-types'

const LENGTH_PRIOR = 0.02

export type SessionRow = {
  id: number
  agent: AiVaultAgent
  session_id: string
  file_path: string
  codex_home: string | null
  log_file_path?: string | null
  title: string
  cwd: string | null
  branch: string | null
  updated_at: string | null
  message_count: number
  resume_command: string
  content_hash: string | null
  content_hash_count: number
}

export type MessageRow = {
  rowid: number
  score: number
  session_row_id: number
  role: string
  ts: string | null
}

export type RankedSession = {
  session: SessionRow
  /** Null on an operator-only page: the session matched no text at all. */
  message: MessageRow | null
  score: number
  duplicateCount: number
}

/** `titleFit`: how closely its title or name fits; relevance lists the closest first, then message-only hits. */
type Candidate = RankedSession & { titleFit: AiVaultTitleFit }

/** Rank and fold duplicates across the full candidate list before the engine slices cursor pages. */
export function rankSessionHits(
  sessions: readonly SessionRow[],
  matches: ReadonlyMap<number, MessageRow>,
  sort: SessionSearchSort,
  /** Title matches: those found with no message hit, and the test for the message hits. */
  titled?: { sessions: readonly SessionRow[]; fit: (session: SessionRow) => AiVaultTitleFit }
): RankedSession[] {
  const seen = new Set(sessions.map((session) => session.id))
  const titleOnly = titled?.sessions.filter((session) => !seen.has(session.id)) ?? []
  const scored = collapseDuplicates(
    [...sessions, ...titleOnly].map((session) => {
      const message = matches.get(session.id) ?? null
      return {
        session,
        message,
        score: (message?.score ?? 0) - LENGTH_PRIOR * Math.log(1 + session.message_count),
        duplicateCount: 1,
        titleFit: titled?.fit(session) ?? AI_VAULT_TITLE_FIT.none
      }
    })
  )
  // Closest title first, then within each closeness message hits before none and by score; newer
  // sessions win ties and row ids make cursor order deterministic.
  scored.sort(
    (left, right) =>
      (sort === 'newest' ? 0 : relevance(left, right)) ||
      (right.session.updated_at ?? '').localeCompare(left.session.updated_at ?? '') ||
      left.session.id - right.session.id
  )
  return scored
}

function relevance(left: Candidate, right: Candidate): number {
  return (
    right.titleFit - left.titleFit ||
    Number(right.message !== null) - Number(left.message !== null) ||
    // Without a message the score is only the length prior, which would list short sessions first.
    (left.message ? right.score - left.score : 0)
  )
}

/** Fold identical transcripts at query time so per-file indexing cursors and deletion remain independent. */
function collapseDuplicates(scored: Candidate[]): Candidate[] {
  const groups = new Map<string, Candidate[]>()
  for (const entry of scored) {
    const { content_hash: hash, content_hash_count: count, id } = entry.session
    const key = isCollapsibleContentHash(hash, count) ? `hash:${hash}` : `session:${id}`
    const group = groups.get(key)
    if (group) {
      group.push(entry)
    } else {
      groups.set(key, [entry])
    }
  }
  const collapsed: Candidate[] = []
  for (const group of groups.values()) {
    if (group.length === 1) {
      collapsed.push(group[0]!)
      continue
    }
    const winner = group.reduce((best, entry) => (isNewer(entry, best) ? entry : best))
    collapsed.push({
      ...winner,
      duplicateCount: group.length,
      titleFit: group.map((entry) => entry.titleFit).reduce(closerAiVaultTitleFit)
    })
  }
  return collapsed
}

function isNewer(entry: RankedSession, best: RankedSession): boolean {
  // A copy found only by its title never replaces the copy whose message matched.
  if ((entry.message === null) !== (best.message === null)) {
    return best.message === null
  }
  const order = (entry.session.updated_at ?? '').localeCompare(best.session.updated_at ?? '')
  return order === 0 ? entry.score > best.score : order > 0
}

export function sessionRowToHitFields(
  session: SessionRow
): Omit<SessionSearchHit, 'score' | 'evidence' | 'source' | 'duplicateCount'> {
  return {
    agent: session.agent,
    sessionId: session.session_id,
    filePath: session.file_path,
    codexHome: session.codex_home,
    ...(session.log_file_path ? { logFilePath: session.log_file_path } : {}),
    title: session.title,
    cwd: session.cwd,
    branch: session.branch,
    updatedAt: session.updated_at,
    messageCount: session.message_count,
    resumeCommand: session.resume_command
  }
}
