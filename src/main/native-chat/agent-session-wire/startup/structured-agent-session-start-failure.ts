// The adapter that holds the protocol connection decides whether a failed start may run again;
// the host reads only this verdict, never provider error classes.

import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ProviderRelayNoSpawnReason } from '../../../provider-relay/provider-relay-front-pins'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  isAgentSessionRefusalError,
  isAgentSessionWireRefusalCode
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { errorMessage } from '../../../../shared/errors/error-message'
import { findInErrorChain } from '../../../provider-process/provider-error-chain'
import {
  providerExecutableMissing,
  providerLaunchFolderMissing
} from '../../../provider-process/provider-executable-missing'
import { providerRequestTimeoutOf } from '../../../provider-process/provider-request-timeout'
import { argumentProblemOf } from '../../agent-launch/structured-agent-arguments-error'
import { agentCliInstallationProblemOf } from '../../agent-launch/agent-cli-installation-error'
import {
  AgentSessionAcquisitionRefusal,
  isAgentSessionPreSpawnError
} from '../providers/structured-agent-session-adapter-errors'
import {
  AgentSessionAcquisitionExitProvenError,
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRootExitObservedError
} from '../acquisition/structured-agent-session-acquisition-errors'
import {
  launchPreparationDiagnosticOf,
  providerExitObserved,
  providerStartupFailureFact,
  startupAcquisitionRefusal,
  withObservedProviderExit
} from './structured-agent-session-failure-text'

/** `safe`: the agent gave no answer before its output ended, or declared its answer temporary. */
export type AgentSessionStartRetry = 'safe' | 'never'

/** An adapter's reading of one error in the chain: the agent's answer, final or declared
 *  temporary; Orca's own record of its transport ending with no answer once output drained; an
 *  SDK's report of that ending, which tells less than Orca's record of it; or `never`, Orca's own
 *  refusal, which only a later send may start again. */
export type AgentSessionStartAnswer = (
  cause: Error
) => 'final' | 'temporary' | 'exited' | 'reported' | 'never' | undefined

/** The closed names of start verdicts a send's start may replay once: logged, never free text. */
export type AgentSessionStartReplayKey =
  | 'claude-no-login'
  | 'codex-relay-no-spawn'
  | 'acp-empty-model-list'

export class AgentSessionStartFailure extends Error {
  readonly fact: SubmissionRejectionFact

  /** `replayOnce`: a `safe` verdict that a send's start may run again only once, under this key;
   *  everywhere else, and once spent, the start ends with `fact` as a final answer would. */
  constructor(
    cause: unknown,
    readonly retry: AgentSessionStartRetry,
    fact?: SubmissionRejectionFact,
    readonly replayOnce?: AgentSessionStartReplayKey,
    readonly replayAccount?: AgentSessionAccountHome,
    readonly replayReason?: ProviderRelayNoSpawnReason
  ) {
    super(errorMessage(cause), { cause })
    this.name = 'AgentSessionStartFailure'
    this.fact = fact ?? providerStartupFailureFact(cause)
  }
}

/** One verdict from every observation an adapter kept of a failed start: the operation's errors,
 *  a failed result seen for it and Orca's own record of its process ending, earliest first. It
 *  may run again only if every observation allows it; the most specific one explains it, ties
 *  going to the earliest. `exited`: the adapter saw its process end on its own, which words even
 *  a final answer as the agent's own failure to start without changing whether it may run again. */
export function agentSessionStartFailure(
  evidence: unknown,
  answer?: AgentSessionStartAnswer,
  exited = false
): AgentSessionStartFailure {
  const observed = Array.isArray(evidence)
    ? evidence.filter((cause, index) => cause != null && evidence.indexOf(cause) === index)
    : [evidence]
  const verdict = observed.find((cause) => cause instanceof AgentSessionStartFailure)
  if (verdict) {
    return verdict
  }
  const readings = observed.map((cause) => startDisposition(cause, answer))
  const ranks = observed.map((cause, index) => explanationRank(cause, readings[index].answers))
  const selected = ranks.indexOf(Math.min(...ranks))
  const error = observed[selected]
  // An adapter's own exit error words the start as the agent's failure, as an observed exit does.
  const worded =
    (exited || readings[selected].exited) && error instanceof Error
      ? withObservedProviderExit(new Error(error.message, { cause: error }))
      : error
  const retry = readings.every((reading) => reading.retry === 'safe') ? 'safe' : 'never'
  const fact = providerStartupFailureFact(worded)
  // The adapter's final answer outlives the exit wording, so mail stops resending into it.
  const final = retry === 'never' && readings.some((reading) => reading.answers.has('final'))
  return new AgentSessionStartFailure(error, retry, final ? { ...fact, startFinal: true } : fact)
}

/** Most specific first: what the user can act on, the request's deadline, the agent's answer,
 *  Orca's record of its exit, an SDK's report of that exit, then anything else. */
function explanationRank(cause: unknown, answers: ReadonlySet<string | undefined>): number {
  const rank = [
    agentCliInstallationProblemOf(cause),
    startupAcquisitionRefusal(cause),
    providerExecutableMissing(cause),
    providerLaunchFolderMissing(cause),
    launchPreparationDiagnosticOf(cause) ?? argumentProblemOf(cause),
    providerRequestTimeoutOf(cause),
    ['final', 'temporary', 'never', 'safe'].some((read) => answers.has(read)) ||
      providerResourcePressure(cause),
    answers.has('exited') || providerExitObserved(cause),
    answers.has('reported')
  ].findIndex(Boolean)
  return rank === -1 ? 9 : rank
}

/** The adapter's verdict on an error where it read an answer or its own exit; otherwise none. */
export function agentSessionStartVerdict(
  error: unknown,
  answer: AgentSessionStartAnswer
): AgentSessionStartFailure | undefined {
  if (error instanceof AgentSessionStartFailure) {
    return error
  }
  const answered = findInErrorChain(error, (cause) =>
    answer(cause) === undefined ? undefined : true
  )
  return answered ? agentSessionStartFailure(error, answer) : undefined
}

/** Acquisition failures keep at their top the exit proofs and refusals lease bookkeeping reads;
 *  the adapter's verdict goes beneath them, so a final answer outlives its cleanup's proof. */
export function agentSessionAcquireFailure(
  error: unknown,
  answer: AgentSessionStartAnswer
): unknown {
  if (
    error instanceof AgentSessionAcquisitionRootExitObservedError ||
    error instanceof AgentSessionAcquisitionExitProvenError
  ) {
    const verdict = agentSessionStartVerdict(error.cause, answer)
    if (!verdict || verdict === error.cause) {
      return error
    }
    return error instanceof AgentSessionAcquisitionRootExitObservedError
      ? new AgentSessionAcquisitionRootExitObservedError(verdict, error.deathEvidenceKind)
      : new AgentSessionAcquisitionExitProvenError(verdict)
  }
  if (
    error instanceof AgentSessionAcquisitionExitUnprovenError ||
    error instanceof AgentSessionAcquisitionRefusal ||
    isAgentSessionPreSpawnError(error)
  ) {
    return error
  }
  return agentSessionStartVerdict(error, answer) ?? error
}

/** How each starting acquisition ended before the host committed it ready, with the adapter's
 *  verdict. An acquisition is admitted when it starts and retired once nothing can read its ending:
 *  its start's owner finished, it failed, or its session was released, disposed or closed. A
 *  retired acquisition records nothing, so an exit after ready never leaves an entry behind. */
export class AgentSessionStartEndings {
  private readonly endings = new Map<
    string,
    { generation: string; failure?: AgentSessionStartFailure }
  >()

  /** The session's new acquisition; an earlier one's ending can no longer be read. */
  admit(sessionId: string, generation: string): void {
    this.endings.set(sessionId, { generation })
  }

  /** The first ending of an admitted acquisition is its verdict; later reports change nothing. */
  record(sessionId: string, generation: string, failure: AgentSessionStartFailure): void {
    const admitted = this.endings.get(sessionId)
    if (admitted?.generation === generation) {
      admitted.failure ??= failure
    }
  }

  get(sessionId: string, generation: string): AgentSessionStartFailure | undefined {
    const ended = this.endings.get(sessionId)
    return ended?.generation === generation ? ended.failure : undefined
  }

  /** Without a generation, retires whatever the session holds. */
  retire(sessionId: string, generation?: string): void {
    if (generation === undefined || this.endings.get(sessionId)?.generation === generation) {
      this.endings.delete(sessionId)
    }
  }

  clear(): void {
    this.endings.clear()
  }
}

/** The verdict for an error no adapter converted, such as an acquisition the host wrapped. */
export function agentSessionStartRetry(error: unknown): AgentSessionStartRetry {
  return error instanceof AgentSessionStartFailure ? error.retry : startDisposition(error).retry
}

/** A failed acquisition replays only once its exit is proven and the adapter's verdict allows it. */
export function retryableAgentSessionAcquisition(error: unknown): boolean {
  return (
    (error instanceof AgentSessionAcquisitionExitProvenError ||
      error instanceof AgentSessionAcquisitionRootExitObservedError) &&
    agentSessionStartRetry(error) === 'safe'
  )
}

/** Only consecutive acquisition exit proofs can carry the adapter's original verdict. */
export function provenAgentSessionStartFailure(
  error: unknown,
  depth = 0
): AgentSessionStartFailure | undefined {
  if (
    depth >= 5 ||
    !(
      error instanceof AgentSessionAcquisitionExitProvenError ||
      error instanceof AgentSessionAcquisitionRootExitObservedError
    )
  ) {
    return undefined
  }
  const { cause } = error
  if (!(cause instanceof AgentSessionStartFailure)) {
    return provenAgentSessionStartFailure(cause, depth + 1)
  }
  const excluded = findInErrorChain(cause, (inner) =>
    inner instanceof AggregateError ||
    inner instanceof AgentSessionAcquisitionExitUnprovenError ||
    inner instanceof AgentSessionAcquisitionRefusal ||
    isAgentSessionRefusalError(inner) ||
    isAgentSessionPreSpawnError(inner) ||
    isAgentSessionWireRefusalCode(inner.message)
      ? true
      : undefined
  )
  return excluded ? undefined : cause
}

/** A final answer anywhere in the chain wins. Cleanup's exit proof alone says nothing about the
 *  agent's answer, so only the agent's own exit, a declared temporary answer or a launch short of
 *  host resources permits one more run. */
function startDisposition(
  error: unknown,
  answer?: AgentSessionStartAnswer
): {
  retry: AgentSessionStartRetry
  exited: boolean
  answers: Set<ReturnType<AgentSessionStartAnswer> | AgentSessionStartRetry>
} {
  const answers = new Set<ReturnType<AgentSessionStartAnswer> | AgentSessionStartRetry>()
  findInErrorChain(error, (cause) => {
    answers.add(cause instanceof AgentSessionStartFailure ? cause.retry : answer?.(cause))
    // An adapter's verdict already covers the errors beneath it.
    return cause instanceof AgentSessionStartFailure ? true : undefined
  })
  if (
    providerRequestTimeoutOf(error) ||
    argumentProblemOf(error) ||
    agentCliInstallationProblemOf(error) ||
    providerExecutableMissing(error) ||
    providerLaunchFolderMissing(error) ||
    findInErrorChain(error, (cause) =>
      cause instanceof AggregateError ||
      cause instanceof AgentSessionAcquisitionExitUnprovenError ||
      cause instanceof AgentSessionAcquisitionRefusal ||
      isAgentSessionPreSpawnError(cause)
        ? true
        : undefined
    ) ||
    answers.has('never') ||
    answers.has('final')
  ) {
    return { retry: 'never', exited: false, answers }
  }
  const exited = answers.has('exited') || answers.has('reported')
  const safe =
    exited ||
    answers.has('safe') ||
    answers.has('temporary') ||
    providerExitObserved(error) ||
    providerResourcePressure(error)
  return { retry: safe ? 'safe' : 'never', exited, answers }
}

/** The host ran short of processes or files; the same launch can run once that passes. */
export function providerResourcePressure(error: unknown): boolean {
  return (
    findInErrorChain(error, (cause) =>
      'code' in cause && ['EAGAIN', 'EMFILE', 'ENFILE'].some((code) => code === cause.code)
        ? true
        : undefined
    ) === true
  )
}
