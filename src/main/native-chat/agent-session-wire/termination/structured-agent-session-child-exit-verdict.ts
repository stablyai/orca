// What an agent's exit means, decided once from the evidence and before any effect.

import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionChildExit } from './structured-agent-session-child-exit-record'
import { isFailedClose, provenEndFailure } from './structured-agent-session-ended-child-failure'

type ChildClose = StructuredAgentSessionProviderChild['close']

/** What becomes of sends the agent never ran; `settle` leaves them to the exit settlement. */
type UnrunSends =
  | { kind: 'settle' }
  | { kind: 'cancel' }
  | { kind: 'hold'; cause: 'hostRestarted' | 'chatClosed' }

export type StructuredAgentSessionChildExitVerdict = {
  /** Orca asked for this end, and not because something had failed. */
  expected: boolean
  duringStartup: boolean
  /** The exit was not seen from the agent itself, so it may still run. */
  outcomeLost: boolean
  /** It ended unasked or its connection dropped; a handoff to its daemon at quit alone does not count. */
  disconnected: boolean
  /** Orca evicted an agent it had confirmed idle. */
  evictedAtRest: boolean
  /** What ended the agent, for the log and the lease. */
  failure: SubmissionRejectionFact | undefined
  /** The failure the chat owes the user. */
  reportedFailure: SubmissionRejectionFact | undefined
  unrunSends: UnrunSends
  /** The close already requested when the exit arrived; one requested later cannot change this. */
  close: ChildClose
  /** What a startup attempt still waiting on this child is told. */
  startupEnd: { byOrca: boolean; failure?: SubmissionRejectionFact; reason?: string }
}

export function structuredAgentSessionChildExitVerdict(
  child: Pick<StructuredAgentSessionProviderChild, 'phase' | 'close' | 'outcomeLost'>,
  exit: StructuredAgentSessionChildExit,
  handedOffAtQuit: boolean
): StructuredAgentSessionChildExitVerdict {
  const { close } = child
  const expected = endedAsAsked(close, exit)
  // Host phase classifies startup failure even if adapters omit the flag.
  const duringStartup = child.phase === 'starting'
  const connectionLost = Boolean(exit.outcomeLost || child.outcomeLost)
  const outcomeLost = connectionLost || handedOffAtQuit
  const closeFailure = provenEndFailure(close?.failure, outcomeLost)
  const failure = isFailedClose(close) ? closeFailure : provenEndFailure(exit.failure, outcomeLost)
  return {
    expected,
    duringStartup,
    outcomeLost,
    disconnected: !expected || connectionLost,
    evictedAtRest: expected && !duringStartup && close?.cause === 'evict' && close.resting === true,
    failure,
    reportedFailure: expected ? hostStoppedStartFailure(duringStartup, close, exit) : failure,
    unrunSends: expected ? unrunSendsAfterClose(duringStartup, close, exit) : { kind: 'settle' },
    close,
    startupEnd: {
      byOrca: expected || !!close,
      ...(closeFailure ? { failure: closeFailure, reason: close?.reason ?? exit.reason } : {})
    }
  }
}

function endedAsAsked(close: ChildClose, exit: StructuredAgentSessionChildExit): boolean {
  if (isFailedClose(close)) {
    return false
  }
  // The user's Stop ended it, though a plugin's unanswered prompt reads as a failure.
  const stoppedPlugin = exit.failure?.kind === 'pluginInputRequired' && close?.cause === 'user-stop'
  return exit.expected || stoppedPlugin
}

/** A host Stop fails the start it cut short; every other requested close fails nothing. */
function hostStoppedStartFailure(
  duringStartup: boolean,
  close: ChildClose,
  exit: StructuredAgentSessionChildExit
): SubmissionRejectionFact | undefined {
  return duringStartup && close?.cause === 'host-stop'
    ? (exit.failure ?? close.failure ?? agentSessionFailureFact('hostStopped'))
    : undefined
}

/** Unanswered startup sends never ran: a personal Stop cancels, a host Stop fails, any other close keeps the text. */
function unrunSendsAfterClose(
  duringStartup: boolean,
  close: ChildClose,
  exit: StructuredAgentSessionChildExit
): UnrunSends {
  switch (close?.cause) {
    case 'user-stop':
      return { kind: duringStartup ? 'cancel' : 'settle' }
    case 'host-stop':
    case 'context-clear':
      return { kind: 'settle' }
    case 'user-close':
    case 'evict':
    case undefined:
      return exit.startupUnanswered
        ? { kind: 'hold', cause: close?.quit ? 'hostRestarted' : 'chatClosed' }
        : { kind: 'settle' }
  }
}
