import { antigravitySessionOrigin } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  isAntigravityChunkTranscriptPath,
  isAntigravityFullTranscriptPath,
  isAntigravitySessionSlotTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { splitOpenCodeSqliteCandidate } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { isOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { sessionFileExecutionNamespace } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  codexSessionAliasKey,
  codexSessionAliasBeats
} from '../scanners/codex/codex-session-root-dedup'
import { sessionSortTime } from './session-scanner-accumulator'

export function sessionAliasKey(session: AiVaultSession): string | null {
  if (isOrcaJournalSessionPath(session.filePath)) {
    return null
  }
  if (session.agent === 'antigravity') {
    const origin = antigravitySessionOrigin(session.filePath)
    if (origin === 'antigravity-cli' || isAntigravitySessionSlotTranscriptPath(session.filePath)) {
      return `antigravity\0${session.executionHostId}\0cli\0${sessionFileExecutionNamespace(session.filePath)}\0${session.sessionId}`
    }
    const root = session.filePath
      .split(/[\\/]+/)
      .slice(0, isAntigravityChunkTranscriptPath(session.filePath) ? -6 : -4)
      .join('/')
    return `antigravity\0${session.executionHostId}\0${origin}\0${root}\0${session.sessionId}`
  }
  if (session.agent === 'kiro') {
    // Collapse duplicate copies of one session across KIRO_HOME and ~/.kiro on the same host/distro.
    return `kiro\0${session.executionHostId}\0${sessionFileExecutionNamespace(session.filePath)}\0${session.sessionId}`
  }
  if (session.agent !== 'devin') {
    const codexKey = codexSessionAliasKey(session)
    return codexKey ? `codex\0${codexKey}` : null
  }
  const sqlite = splitOpenCodeSqliteCandidate(session.filePath, 'devin')
  const cliDir = (sqlite?.dbPath ?? session.filePath)
    .split(/[\\/]/)
    .slice(0, sqlite ? -1 : -2)
    .join('/')
  return `devin\0${session.executionHostId}\0${cliDir}\0${session.sessionId}`
}

function sessionAliasBeats(candidate: AiVaultSession, best: AiVaultSession): boolean {
  if (candidate.agent === 'antigravity') {
    if (candidate.messageCount > 0 !== best.messageCount > 0) {
      return candidate.messageCount > 0
    }
    if (
      isAntigravityFullTranscriptPath(candidate.filePath) !==
      isAntigravityFullTranscriptPath(best.filePath)
    ) {
      return isAntigravityFullTranscriptPath(candidate.filePath)
    }
    return sessionSortTime(candidate) > sessionSortTime(best)
  }
  if (candidate.agent === 'kiro') {
    const candidateTime = sessionSortTime(candidate)
    const bestTime = sessionSortTime(best)
    if (candidateTime !== bestTime) {
      return candidateTime > bestTime
    }
    if (candidate.messageCount !== best.messageCount) {
      return candidate.messageCount > best.messageCount
    }
    return candidate.filePath < best.filePath
  }
  if (candidate.agent !== 'devin') {
    return codexSessionAliasBeats(candidate, best)
  }
  const candidateHasMessages = candidate.messageCount > 0
  const bestHasMessages = best.messageCount > 0
  if (candidateHasMessages !== bestHasMessages) {
    return candidateHasMessages
  }
  const candidateSqlite = splitOpenCodeSqliteCandidate(candidate.filePath, 'devin') !== null
  const bestSqlite = splitOpenCodeSqliteCandidate(best.filePath, 'devin') !== null
  if (candidateSqlite !== bestSqlite) {
    return candidateSqlite
  }
  const candidateTime = sessionSortTime(candidate)
  const bestTime = sessionSortTime(best)
  if (candidateTime !== bestTime) {
    return candidateTime > bestTime
  }
  // The database can give both exports the same activity time.
  if (candidate.modifiedAt !== best.modifiedAt) {
    return Date.parse(candidate.modifiedAt) > Date.parse(best.modifiedAt)
  }
  const candidateCurrent = parentPathSegmentEquals(candidate.filePath, 'agent_logs')
  const bestCurrent = parentPathSegmentEquals(best.filePath, 'agent_logs')
  if (candidateCurrent !== bestCurrent) {
    return candidateCurrent
  }
  return candidate.filePath < best.filePath
}

function parentPathSegmentEquals(filePath: string, expected: string): boolean {
  const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  if (lastSep === -1) {
    return false
  }
  const prevSep =
    lastSep > 0
      ? Math.max(filePath.lastIndexOf('/', lastSep - 1), filePath.lastIndexOf('\\', lastSep - 1))
      : -1
  const start = prevSep + 1
  return lastSep - start === expected.length && filePath.startsWith(expected, start)
}

export function dedupeScannedSessions(sessions: readonly AiVaultSession[]): AiVaultSession[] {
  const len = sessions.length
  const keys: (string | null)[] = []
  const bestByKey = new Map<string, AiVaultSession>()
  for (let i = 0; i < len; i += 1) {
    const session = sessions[i]
    const key = sessionAliasKey(session)
    keys.push(key)
    if (!key) {
      continue
    }
    const best = bestByKey.get(key)
    if (!best || sessionAliasBeats(session, best)) {
      bestByKey.set(key, session)
    }
  }
  const out: AiVaultSession[] = []
  for (let i = 0; i < len; i += 1) {
    const key = keys[i]
    const session = sessions[i]
    if (!key || bestByKey.get(key) === session) {
      out.push(session)
    }
  }
  return out
}

type SessionWinner = { session: AiVaultSession; indices: number | number[] }

/** Scan-local accumulation; parsed rows must not be mutated after admission. */
export class ScannedSessionCollection {
  private readonly sessions = new Map<number, AiVaultSession>()
  // Reuse sessionId keys; allocate alias maps only for IDs spanning hosts, namespaces, or rollouts.
  private readonly winnersBySessionId = new Map<
    string,
    SessionWinner | Map<string, SessionWinner>
  >()
  private nextIndex = 0

  get size(): number {
    return this.sessions.size
  }

  values(): IterableIterator<AiVaultSession> {
    return this.sessions.values()
  }

  add(session: AiVaultSession): boolean {
    const key = sessionAliasKey(session)
    const index = this.nextIndex++
    if (key && !this.admit(session, key, index)) {
      return false
    }
    this.sessions.set(index, session)
    return true
  }

  private admit(session: AiVaultSession, key: string, index: number): boolean {
    const bucket = this.winnersBySessionId.get(session.sessionId)
    if (bucket instanceof Map) {
      const winner = this.contest(bucket.get(key), session, index)
      if (winner) {
        bucket.set(key, winner)
      }
      return winner !== null
    }
    const bucketKey = bucket && sessionAliasKey(bucket.session)
    if (bucket && bucketKey && bucketKey !== key) {
      this.winnersBySessionId.set(
        session.sessionId,
        new Map([
          [bucketKey, bucket],
          [key, { session, indices: index }]
        ])
      )
      return true
    }
    const winner = this.contest(bucket, session, index)
    if (winner) {
      this.winnersBySessionId.set(session.sessionId, winner)
    }
    return winner !== null
  }

  private contest(
    best: SessionWinner | undefined,
    session: AiVaultSession,
    index: number
  ): SessionWinner | null {
    if (!best) {
      return { session, indices: index }
    }
    if (best.session === session) {
      // The batch filter retains every occurrence of the winning object.
      if (typeof best.indices === 'number') {
        best.indices = [best.indices, index]
      } else {
        best.indices.push(index)
      }
      return best
    }
    if (!sessionAliasBeats(session, best.session)) {
      return null
    }
    if (typeof best.indices === 'number') {
      this.sessions.delete(best.indices)
    } else {
      for (const previousIndex of best.indices) {
        this.sessions.delete(previousIndex)
      }
    }
    return { session, indices: index }
  }
}
