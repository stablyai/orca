import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isCodexRelayReplay } from '../../app-server/codex-app-server-relay'
import { retireSharedCodexServersForAuth } from '../../app-server/shared-servers/codex-shared-server-pool'
import type {
  CodexAcquisitionAttempt,
  CodexSession
} from '../session-lifecycle/codex-structured-session-state'

// Per-CODEX_HOME monotonic counter bumped on notSignedIn failure or managed-account reauth so
// idle/next-turn sessions recycle stale app-servers holding revoked OAuth tokens in memory.
const authEpochByHome = new Map<string, number>()
// Homes currently known to be signed out: prevents repeat failures before re-login from thrashing
// unrelated idle servers on every failed turn until a fresh turn succeeds or reauth completes.
const signedOutHomes = new Set<string>()
const historicalReplaySessions = new WeakSet<object>()

function homeKey(codexHome: string | null | undefined): string | null {
  return codexHome ? normalizeRuntimePathForComparison(codexHome) : null
}

function isHistoricalReplay(session: Pick<CodexSession, 'connection'>): boolean {
  return (
    historicalReplaySessions.has(session) ||
    session.connection.relay?.replaying?.() === true ||
    isCodexRelayReplay(session.connection.relay)
  )
}

export function runWithCodexHistoricalReplay<T>(
  session: object,
  replayed: boolean,
  fn: () => T
): T {
  if (!replayed) {
    return fn()
  }
  const already = historicalReplaySessions.has(session)
  historicalReplaySessions.add(session)
  try {
    return fn()
  } finally {
    if (!already) {
      historicalReplaySessions.delete(session)
    }
  }
}

export function runWhileSettlingKeptCodexSession(
  session: CodexSession,
  settle: (() => void) | undefined
): void {
  if (settle) {
    runWithCodexHistoricalReplay(session, true, settle)
  }
}

export type CodexSessionAuthState = {
  epoch: number
  unverified?: boolean
  retired?: boolean
}

export function recordCodexAttemptAuthLaunch(
  attempt: Pick<CodexAcquisitionAttempt, 'auth'>,
  codexHome: string | null | undefined
): void {
  const key = homeKey(codexHome)
  attempt.auth = {
    epoch: key ? (authEpochByHome.get(key) ?? 0) : 0,
    ...(key !== null && signedOutHomes.has(key) ? { unverified: true } : {})
  }
}

export function resetKeptCodexAttemptAuth(attempt: Pick<CodexAcquisitionAttempt, 'auth'>): void {
  attempt.auth = { epoch: 0 }
}

export function codexAuthEpochForHome(codexHome: string | null | undefined): number {
  const key = homeKey(codexHome)
  return key ? (authEpochByHome.get(key) ?? 0) : 0
}

export function isCodexHomeAuthRetired(
  codexHome: string | null | undefined,
  launchedEpoch: number | undefined
): boolean {
  if (launchedEpoch === undefined) {
    return false
  }
  const key = homeKey(codexHome)
  return key !== null && (authEpochByHome.get(key) ?? 0) > launchedEpoch
}

export function retireCodexAuthForHome(
  codexHome: string | null | undefined,
  accountId?: string
): void {
  const key = homeKey(codexHome)
  if (key && codexHome) {
    signedOutHomes.delete(key)
    authEpochByHome.set(key, (authEpochByHome.get(key) ?? 0) + 1)
    retireSharedCodexServersForAuth(codexHome, accountId)
  }
}

export function noteCodexSessionTurnSucceeded(
  session: Pick<CodexSession, 'ended' | 'connection' | 'codexHome' | 'auth'>
): void {
  if (isHistoricalReplay(session) || isCodexSessionAuthRetired(session)) {
    return
  }
  if (session.auth) {
    session.auth.unverified = false
  }
  const key = homeKey(session.codexHome)
  if (key) {
    signedOutHomes.delete(key)
  }
}

export function noteCodexSessionAuthFailure(
  session: Pick<CodexSession, 'connection' | 'codexHome' | 'auth'>
): void {
  const alreadyRetired = session.auth?.retired === true || session.connection.authRetired === true
  session.connection.markAuthRetired?.()
  const auth = session.auth ?? (session.auth = { epoch: 0 })
  auth.retired = true
  if (alreadyRetired || auth.unverified === true || isHistoricalReplay(session)) {
    return
  }
  const key = homeKey(session.codexHome)
  // Only a live session at the current epoch bumps the home once on entry into signed-out; a late
  // failure from an already-superseded server must not retire a freshly authenticated replacement.
  if (
    key &&
    session.codexHome &&
    !signedOutHomes.has(key) &&
    !isCodexHomeAuthRetired(session.codexHome, auth.epoch)
  ) {
    signedOutHomes.add(key)
    authEpochByHome.set(key, (authEpochByHome.get(key) ?? 0) + 1)
    retireSharedCodexServersForAuth(session.codexHome)
  }
}

export function noteCodexAcquisitionAuthFailure(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  acquisition: CodexAcquisitionAttempt['window']
): void {
  const published = sessions.get(sessionId)
  if (published?.connection === acquisition.connection) {
    noteCodexSessionAuthFailure(published)
  } else {
    acquisition.connection?.markAuthRetired?.()
  }
}

export function isCodexSessionAuthRetired(
  session: Pick<CodexSession, 'ended' | 'connection' | 'codexHome' | 'auth'> | undefined
): boolean {
  if (!session || session.ended) {
    return false
  }
  return (
    session.auth?.retired === true ||
    session.connection.authRetired === true ||
    isCodexHomeAuthRetired(session.codexHome, session.auth?.epoch)
  )
}
