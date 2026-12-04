// A saved session whose reopen fails in a way a resend repeats would fail every send the same way.
// The breaker remembers that failure for a short window, so a later start opens a replacement
// session carrying the chat's history instead of reopening the saved one again.

import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { findInErrorChain } from '../../../provider-process/provider-error-chain'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { providerRequestTimeoutOf } from '../../../provider-process/provider-request-timeout'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import {
  AcpAgentExitedError,
  acpProviderOutageAnswer,
  isAcpAuthenticateFailure
} from '../../transport/acp-errors'
import { acpAuthenticationRequired } from '../../turns/acp-prompt-failure'
import {
  acpReplacement,
  reopenAcpSession,
  type AcpSessionReopen,
  type AcpSessionReopenOutcome
} from './acp-session-reopen-failure'

/** `outage`: the agent answered that its service is unavailable. The others gave no answer. */
export type AcpReopenFailureCause = 'outage' | 'timeout' | 'exited'

export const ACP_REOPEN_FAILURE_TTL_MS = 15 * 60_000

// The last failed reopen per chat and saved session, per app run: a restart forgets every failure
// and tries each saved session again.
const lastFailures = new BoundedMap<string, { cause: AcpReopenFailureCause; failedAt: number }>({
  maxEntries: 256
})

/** A failure older than the window says nothing. */
function lastFailure(key: string, now: number): AcpReopenFailureCause | undefined {
  const failure = lastFailures.get(key)
  if (failure && now - failure.failedAt >= ACP_REOPEN_FAILURE_TTL_MS) {
    lastFailures.delete(key)
    return undefined
  }
  return failure?.cause
}

type AcpReopenStart = {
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
  /** The last reopen hung or ended the agent: open the replacement without reopening. */
  readonly skipsReopen: boolean
  /** Remembers a failed reopen a resend would repeat. True when the agent answered an outage on
   *  two starts running: it still answers, so this start can open the replacement itself. */
  failed(refusal: unknown): boolean
  reopened(): void
}

/** Null unless the agent opts in and this is a fresh process: a kept agent still runs the session. */
export function acpReopenBreaker(start: AcpReopenStart & { key: string }): AcpReopenBreaker | null {
  const { spec, key } = start
  if (!spec.reopenRecovery || start.connection.kept) {
    return null
  }
  const prior = lastFailure(key, start.now())
  return {
    timeoutMs: spec.reopenRecovery.resumeTimeoutMs,
    skipsReopen: prior !== undefined && prior !== 'outage',
    failed: (refusal) => {
      const cause = acpReopenFailureCause(refusal, start)
      if (!cause) {
        return false
      }
      lastFailures.set(key, { cause, failedAt: start.now() })
      return cause === 'outage' && prior === 'outage'
    },
    reopened: () => {
      lastFailures.delete(key)
    }
  }
}

/** Reopens a start's saved session, or replaces one whose reopen keeps failing. */
export async function reopenAcpSessionUnderBreaker<Opened>(
  breaker: AcpReopenBreaker | null,
  reopen: AcpSessionReopen<Opened>
): Promise<AcpSessionReopenOutcome<Opened>> {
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
      return replaced(error)
    }
    throw error
  }
}
