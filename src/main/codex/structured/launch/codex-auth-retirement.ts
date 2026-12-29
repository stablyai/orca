import { codexAuthEpochForHome, advanceCodexAuthEpochForHome } from './codex-auth-epoch'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
export { codexAuthEpochForHome } from './codex-auth-epoch'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isCodexRelayReplay } from '../../app-server/codex-app-server-relay'
import { retireSharedCodexServersForAuth } from '../../app-server/shared-servers/codex-shared-server-pool'
import type {
  CodexAcquisitionAttempt,
  CodexSession
} from '../session-lifecycle/codex-structured-session-state'

// Homes currently known to be signed out: prevents repeat failures before re-login from thrashing
// unrelated idle servers on every failed turn until a fresh turn succeeds or reauth completes.
const signedOutHomes = new Set<string>()
const historicalReplaySessions = new WeakSet<object>()

function homeKey(codexHome: string | null | undefined): string | null {
  return codexHome ? normalizeRuntimePathForComparison(codexHome) : null
}

export function isCodexHistoricalReplay(session: Pick<CodexSession, 'connection'>): boolean {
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
  configSignature?: string
  unverified?: boolean
  retired?: boolean
}

export function recordCodexAttemptAuthLaunch(
  attempt: Pick<CodexAcquisitionAttempt, 'auth'>,
  codexHome: string | null | undefined
): void {
  const key = homeKey(codexHome)
  attempt.auth = {
    epoch: key ? codexAuthEpochForHome(key) : 0,
    configSignature: codexHomeConfigSignature(codexHome),
    ...(key !== null && signedOutHomes.has(key) ? { unverified: true } : {})
  }
}

function codexHomeConfigSignature(codexHome: string | null | undefined): string {
  try {
    const file = statSync(join(codexHome || getSystemCodexHomePath(), 'config.toml'))
    return [file.dev, file.ino, file.size, file.mtimeMs].join(':')
  } catch {
    return 'missing'
  }
}

export function resetKeptCodexAttemptAuth(attempt: Pick<CodexAcquisitionAttempt, 'auth'>): void {
  attempt.auth = { epoch: 0 }
}

export function isCodexHomeAuthRetired(
  codexHome: string | null | undefined,
  launchedEpoch: number | undefined
): boolean {
  if (launchedEpoch === undefined) {
    return false
  }
  const key = homeKey(codexHome)
  return key !== null && codexAuthEpochForHome(key) > launchedEpoch
}

export function retireCodexAuthForHome(
  codexHome: string | null | undefined,
  accountId?: string
): void {
  const key = homeKey(codexHome)
  if (key && codexHome) {
    signedOutHomes.delete(key)
    advanceCodexAuthEpochForHome(key)
    retireSharedCodexServersForAuth(codexHome, accountId)
  }
}

export function noteCodexSessionTurnSucceeded(
  session: Pick<CodexSession, 'ended' | 'connection' | 'codexHome' | 'auth'>
): void {
  if (isCodexHistoricalReplay(session) || isCodexSessionAuthRetired(session)) {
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
  if (alreadyRetired || auth.unverified === true || isCodexHistoricalReplay(session)) {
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
    advanceCodexAuthEpochForHome(key)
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
    (session.auth?.configSignature !== undefined &&
      session.auth.configSignature !== codexHomeConfigSignature(session.codexHome)) ||
    isCodexHomeAuthRetired(session.codexHome, session.auth?.epoch)
  )
}
