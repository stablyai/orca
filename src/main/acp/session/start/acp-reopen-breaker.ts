// A saved session whose reopen fails in a way a resend repeats would fail every send the same way.
// The breaker remembers that failure for a short window, so a later start opens a replacement
// session carrying the chat's history instead of reopening the saved one again.

import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { findInErrorChain } from '../../../provider-process/provider-error-chain'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { providerRequestTimeoutOf } from '../../../provider-process/provider-request-timeout'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import {
  AcpAgentExitedError,
  acpProviderOutageAnswer,
  isAcpAuthenticateFailure,
  temporaryAcpProviderAnswer
} from '../../transport/acp-errors'
import { acpAuthenticationRequired } from '../../turns/acp-prompt-failure'
import {
  acpReplacement,
  reopenAcpSession,
  type AcpSessionReopen,
  type AcpSessionReopenOutcome
} from './acp-session-reopen-failure'
import { withAcpStartupDiagnostic } from './acp-startup-diagnostic'

/** `outage`: the agent answered that its service is unavailable. The others gave no answer. */
export type AcpReopenFailureCause = 'outage' | 'timeout' | 'exited'

export const ACP_REOPEN_FAILURE_TTL_MS = 15 * 60_000

type AcpReopenFailure = {
  cause: AcpReopenFailureCause
  failedAt: number
  /** The send whose start failed: its own later attempts reopen again, only a later send replaces. */
  send: WeakRef<AbortSignal> | undefined
}

// The last failed reopen per chat and saved session, per app run: a restart forgets every failure
// and tries each saved session again.
const lastFailures = new BoundedMap<string, AcpReopenFailure>({ maxEntries: 256 })

/** A failure older than the window says nothing, and one this send's own earlier attempt recorded
 *  does not decide for it: an agent exit can end every reopen pending on it, healthy ones included. */
function lastFailure(
  key: string,
  now: number,
  send: AbortSignal | undefined
): AcpReopenFailureCause | undefined {
  const failure = lastFailures.get(key)
  if (failure && now - failure.failedAt >= ACP_REOPEN_FAILURE_TTL_MS) {
    lastFailures.delete(key)
    return undefined
  }
  return send && failure?.send?.deref() === send ? undefined : failure?.cause
}

type AcpReopenStart = {
  /** Every attempt of one send shares its acquire signal; a later send begins a new one. */
  acquire: { signal?: AbortSignal }
  spec: Pick<AcpLaunchSpec, 'reopenRecovery'> & { dialect: AcpDialect }
  connection: Pick<AcpStructuredConnection, 'kept' | 'exited' | 'exitStatus' | 'lostBeforeExit'>
  child: { closeRequested: boolean; journalClosed: unknown }
  signal: AbortSignal
  abandoned: () => boolean
  now: () => number
}

const REOPEN_METHODS = new Set(['session/resume', 'session/load'])

/** Why a reopen failed in a way a resend repeats; null when the failure says nothing about the
 *  saved session. */
function acpReopenFailureCause(
  refusal: unknown,
  start: Omit<AcpReopenStart, 'now'>
): AcpReopenFailureCause | null {
  const { connection, child } = start
  // Stop, close and a relay that lost the exit outcome are not the agent's answer, and sign-in is
  // the user's to fix.
  if (
    start.signal.aborted ||
    start.abandoned() ||
    child.closeRequested ||
    child.journalClosed !== null ||
    providerOutcomeLost(refusal) ||
    connection.exitStatus?.outcomeLost === true ||
    acpAuthenticationRequired(start.spec.dialect, refusal) ||
    isAcpAuthenticateFailure(refusal)
  ) {
    return null
  }
  if (acpProviderOutageAnswer(refusal)) {
    return 'outage'
  }
  const timedOut = providerRequestTimeoutOf(refusal)
  if (timedOut) {
    return REOPEN_METHODS.has(timedOut.method) ? 'timeout' : null
  }
  const exited = findInErrorChain(
    refusal,
    (link) => link instanceof AcpAgentExitedError || undefined
  )
  return exited && connection.exited && connection.lostBeforeExit === undefined ? 'exited' : null
}

/** One start's view of the breaker for its saved session. */
export type AcpReopenBreaker = {
  /** Bounds each reopen request, so a hung one fails well before the startup ceiling. */
  readonly timeoutMs: number
  /** An earlier send's reopen hung or ended the agent: open the replacement without reopening. */
  readonly skipsReopen: boolean
  /** Remembers a failed reopen a resend would repeat. True when the agent answered an outage on
   *  two sends running: it still answers, so this start can open the replacement itself. */
  failed(refusal: unknown): boolean
  reopened(): void
}

/** Null unless the agent opts in and this is a fresh process: a kept agent still runs the session. */
export function acpReopenBreaker(start: AcpReopenStart & { key: string }): AcpReopenBreaker | null {
  const { spec, key } = start
  if (!spec.reopenRecovery || start.connection.kept) {
    return null
  }
  const send = start.acquire.signal
  const prior = lastFailure(key, start.now(), send)
  return {
    timeoutMs: spec.reopenRecovery.resumeTimeoutMs,
    skipsReopen: prior !== undefined && prior !== 'outage',
    failed: (refusal) => {
      const cause = acpReopenFailureCause(refusal, start)
      if (!cause) {
        return false
      }
      lastFailures.set(key, { cause, failedAt: start.now(), send: send && new WeakRef(send) })
      return cause === 'outage' && prior === 'outage'
    },
    reopened: () => {
      lastFailures.delete(key)
    }
  }
}

/** `spent`: the replacement follows a repeated outage, whose reopen already spent this send's
 *  retries. */
export type AcpBreakerReopenOutcome<Opened> = AcpSessionReopenOutcome<Opened> & { spent?: true }

/** Reopens a start's saved session, or replaces one whose reopen keeps failing. */
export async function reopenAcpSessionUnderBreaker<Opened>(
  breaker: AcpReopenBreaker | null,
  reopen: AcpSessionReopen<Opened>
): Promise<AcpBreakerReopenOutcome<Opened>> {
  if (!breaker) {
    return reopenAcpSession(reopen)
  }
  const replaced = (error: unknown) => {
    reopen.warn({ scope: 'acp-reopen-breaker', error })
    const reason = reopen.catchUpOnRestoreFailure ? 'restore-failed-catch-up' : 'restore-failed'
    return { takeover: acpReplacement(reopen.resume.key, reason, reopen.now()) }
  }
  if (breaker.skipsReopen) {
    return replaced('its last reopen got no answer')
  }
  // Only a reopen's own refusal speaks for the saved session; a failed folder listing does not.
  let refusal: unknown
  const reopenIn = async (cwd: string): Promise<Opened> => {
    try {
      const opened = await reopen.reopenIn(cwd)
      breaker.reopened()
      return opened
    } catch (refused) {
      refusal = refused
      throw refused
    }
  }
  try {
    return await reopenAcpSession({ ...reopen, reopenIn })
  } catch (error) {
    const { connection } = reopen
    const over = connection.closed || connection.exited || reopen.abandoned()
    if (breaker.failed(refusal) && !over) {
      return { ...replaced(error), spent: true }
    }
    throw error
  }
}

/** How a replacement that follows a repeated outage fails: the agent's temporary answer to the new
 *  session is final for this send too, as the exhausted reopen's was. */
export function acpSpentReplacementFailure(
  error: unknown,
  connection: AcpStructuredConnection,
  dialect: AcpDialect
): unknown {
  if (!temporaryAcpProviderAnswer(error)) {
    return error
  }
  withAcpStartupDiagnostic(error, connection, dialect)
  return new AgentSessionStartFailure(error, 'never')
}
