import type { NativeChatRestartOffer } from '../../native-chat-recovery/offers/native-chat-restart-host-offer'
import {
  resumeRunInFlight,
  type ResumeRun
} from '../../native-chat-recovery/runs/native-chat-resume-run'
import {
  resumeFailureGuidance,
  resumeFailureSelectable
} from '../../native-chat-recovery/failures/native-chat-resume-failure-guidance'
import {
  resumeRunFailures,
  resumeRunView
} from '../../native-chat-recovery/runs/native-chat-resume-run-view'

/** One computer's resume state, as the status bar reports it. */
export type ResumeHostSummary = Readonly<{
  /** Offered agents not already in a running resume. */
  pendingIds: readonly string[]
  /** The host's resume run while it is in flight. */
  running: Readonly<{ done: number; total: number }> | null
  /** Failed or unconfirmed agents waiting on the person, outside a running resume. */
  failureIds: readonly string[]
  /** Failed agents a retry would actually run. */
  retryIds: readonly string[]
  /** Some failure may still be working, so it reads "to check" rather than "failed". */
  unconfirmed: boolean
  /** This run's agents all resumed and the person hasn't seen the result yet. */
  resumed: number
}>

export const EMPTY_RESUME_HOST: ResumeHostSummary = {
  pendingIds: [],
  running: null,
  failureIds: [],
  retryIds: [],
  unconfirmed: false,
  resumed: 0
}

function retryableFailure(failure: Parameters<typeof resumeFailureGuidance>[0]): boolean {
  if (!resumeFailureSelectable(failure)) {
    return false
  }
  const guidance = resumeFailureGuidance(failure)
  return guidance.primary === 'retry' || guidance.secondary === 'retry'
}

export function resumeHostHasItems(summary: ResumeHostSummary): boolean {
  return (
    summary.pendingIds.length > 0 ||
    summary.running !== null ||
    summary.failureIds.length > 0 ||
    summary.resumed > 0
  )
}

/** The same counts the per-host status segments showed before they moved into the pill. */
export function summarizeResumeHost(
  offer: Pick<NativeChatRestartOffer, 'candidates' | 'failed'>,
  run: ResumeRun | null
): ResumeHostSummary {
  const failureBySession = resumeRunFailures(run, offer.failed)
  const view = run
    ? resumeRunView(run, offer.candidates, (id) => failureBySession.get(id), 'all')
    : null
  const running = run !== null && resumeRunInFlight(run)
  // Count the selection once until the action publishes the host's remaining list.
  const inRun = new Set(running ? run.entries.map((entry) => entry.candidate.sessionId) : [])
  const waiting = [...failureBySession.values()].filter((failure) => !inRun.has(failure.sessionId))
  // Only this run's own completed rows establish its success; older host failures are separate.
  const resumed =
    run !== null &&
    !running &&
    !run.finishedViewShown &&
    view !== null &&
    view.counts.resumed === run.entries.length
      ? view.counts.resumed
      : 0
  // An offered agent with a failure record waits as that failure, as in the resume toast: one
  // that may still be working must never be sent again by Resume, and none is counted twice.
  const failing = new Set(waiting.map((failure) => failure.sessionId))
  return {
    pendingIds: offer.candidates
      .filter((candidate) => !inRun.has(candidate.sessionId) && !failing.has(candidate.sessionId))
      .map((candidate) => candidate.sessionId),
    running: running ? { done: view?.counts.done ?? 0, total: view?.counts.total ?? 0 } : null,
    failureIds: waiting.map((failure) => failure.sessionId),
    // Same rule as the resume toast's Retry, so the pill never retries what the toast wouldn't.
    retryIds: waiting.filter(retryableFailure).map((failure) => failure.sessionId),
    unconfirmed: waiting.some((failure) => failure.outcome === 'unconfirmed'),
    resumed
  }
}

/** A host's published state, so a Busy mark taken against it ends once anything moves. */
export function attentionHostRevision(listedAt: number, summary: ResumeHostSummary): string {
  return `${listedAt}:${JSON.stringify(summary)}`
}

export type AttentionHeadline =
  | Readonly<{ kind: 'resume'; count: number }>
  | Readonly<{ kind: 'resuming'; done: number; total: number }>
  /** `unconfirmed`: some may still be working, so it reads "to check", never "failed". */
  | Readonly<{ kind: 'failed'; count: number; unconfirmed: boolean }>
  | Readonly<{ kind: 'resumed'; count: number }>
  /** `attention`: how many of them failed or wait on the person; the dot shows for those. */
  | Readonly<{ kind: 'updates'; count: number; attention: number }>

/** One update notice; `count` is how many updates it stands for (each agent CLI counts), and
 *  `attentionCount` how many of those failed when it is not all of them. */
export type AttentionUpdateFact = Readonly<{
  attention: boolean
  failed?: boolean
  count: number
  attentionCount?: number
}>

function attentionCount(update: AttentionUpdateFact): number {
  return update.attention ? (update.attentionCount ?? update.count) : 0
}

type AttentionSummary = Readonly<{
  headline: AttentionHeadline | null
  /** Something besides the headline waits in the popover. */
  dot: boolean
  /** An update failed, so the dot is red. */
  updateFailed: boolean
}>

/** Pill = the most pressing agent count across every computer; the dot flags everything else. */
export function summarizeAttention(
  hosts: readonly ResumeHostSummary[],
  updates: readonly AttentionUpdateFact[]
): AttentionSummary {
  let pending = 0
  let failures = 0
  let resumed = 0
  let done = 0
  let total = 0
  let running = false
  let unconfirmed = false
  const updateCount = updates.reduce((sum, update) => sum + update.count, 0)
  const updateFailed = updates.some((update) => update.failed === true)
  for (const host of hosts) {
    unconfirmed ||= host.unconfirmed
    pending += host.pendingIds.length
    failures += host.failureIds.length
    resumed += host.resumed
    if (host.running) {
      running = true
      done += host.running.done
      total += host.running.total
    }
  }
  if (pending > 0) {
    return {
      headline: { kind: 'resume', count: pending },
      dot: failures > 0 || updateCount > 0,
      updateFailed
    }
  }
  if (running) {
    return {
      headline: { kind: 'resuming', done, total },
      dot: failures > 0 || updateCount > 0,
      updateFailed
    }
  }
  if (failures > 0) {
    return {
      headline: { kind: 'failed', count: failures, unconfirmed },
      dot: updateCount > 0,
      updateFailed
    }
  }
  if (resumed > 0) {
    return {
      headline: { kind: 'resumed', count: resumed },
      dot: updateCount > 0,
      updateFailed
    }
  }
  if (updateCount > 0) {
    const attention = updates.reduce((sum, update) => sum + attentionCount(update), 0)
    return {
      headline: { kind: 'updates', count: updateCount, attention },
      dot: attention > 0,
      updateFailed
    }
  }
  return { headline: null, dot: false, updateFailed }
}
