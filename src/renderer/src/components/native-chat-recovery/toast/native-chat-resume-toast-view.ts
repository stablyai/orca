import type { Bot } from '../../../../../shared/bot-types'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/work/workspace-agent-resolution'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import {
  resumeFailureGuidance,
  resumeFailureSelectable
} from '../failures/native-chat-resume-failure-guidance'
import type { ResumeRun, ResumeRunStarter } from '../runs/native-chat-resume-run'
import { resumeRunView } from '../runs/native-chat-resume-run-view'

export type ResumeToastRowState = 'stopped' | 'resuming' | 'resumed' | 'needs-you'

export type ResumeToastRow = Readonly<{
  candidate: ResumeCandidate
  state: ResumeToastRowState
  failure?: ResumeFailure
  /** The host refused it without filing a failure: nothing to retry or dismiss, only to open. */
  openOnly?: true
  /** Its chat is in the resume in flight: only Open is available until that resume settles. */
  held?: true
}>

export type ResumeToastView = Readonly<{
  /** offer: nothing sent yet; resuming: an action is in flight; finished: its reply settled. */
  phase: 'offer' | 'resuming' | 'finished'
  rows: readonly ResumeToastRow[]
  /** failed: needs the person because resuming it went wrong, not because it was left for them. */
  counts: Readonly<{
    resumed: number
    resuming: number
    needsYou: number
    failed: number
    total: number
  }>
  /** What the toast's one Resume button sends: every chat a retry could still help. */
  resumable: readonly string[]
  /** What the toast's Retry sends: failures a retry could fix, never a chat left for the person. */
  retryable: readonly string[]
  interruptedByUpdate: boolean
  startedBy: ResumeRunStarter | null
}>

/** The bot whose chat a resumed row is, among `bots` of `hostId`, the host the report came from. */
export function resumeRowBot(
  bots: readonly Bot[],
  candidate: Pick<ResumeCandidate, 'workspaceId' | 'surface' | 'executionHostId'>,
  hostId: ExecutionHostId
): Bot | null {
  if (
    candidate.surface === 'terminal' ||
    (candidate.executionHostId ?? LOCAL_EXECUTION_HOST_ID) !== hostId
  ) {
    return null
  }
  return resolveWorkspaceAgent(bots, candidate.workspaceId, hostId)?.agent ?? null
}

/** A lone agent's line says it all; Details stays for several agents, the offer, or a failure. */
export function resumeToastShowsDetails(view: ResumeToastView): boolean {
  return view.phase === 'offer' || view.rows.length !== 1 || view.rows[0]?.state === 'needs-you'
}

const ORDER: Record<ResumeToastRowState, number> = {
  'needs-you': 0,
  resuming: 1,
  stopped: 2,
  resumed: 3
}

/** A failure a retry cannot fix stays out of Resume; resuming it would only fail again. */
function resumableByDefault(failure: ResumeFailure | undefined): boolean {
  if (!failure) {
    return true
  }
  if (!resumeFailureSelectable(failure)) {
    return false
  }
  const guidance = resumeFailureGuidance(failure)
  return guidance.primary === 'retry' || guidance.secondary === 'retry'
}

/** A server's own launch resume reports only the agents it did not bring back. */
export function resumeToastLeftOnServer(view: ResumeToastView, remote: boolean): boolean {
  return remote && view.phase === 'finished' && view.startedBy === 'launch'
}

/** "Resumed" only for a chat the host confirmed continued; anything unproven needs the person. */
export function resumeToastView(
  run: ResumeRun | null,
  candidates: readonly ResumeCandidate[],
  failureBySession: ReadonlyMap<string, ResumeFailure>,
  remote = false
): ResumeToastView {
  const listed = [...candidates, ...[...failureBySession.values()].filter(notIn(candidates))]
  const failureFor = (sessionId: string) => failureBySession.get(sessionId)
  const view = run ? resumeRunView(run, listed, failureFor, 'all') : null
  const phase = run === null ? 'offer' : run.inFlight ? 'resuming' : 'finished'
  // One pass over the run, so a large settled run stays linear.
  const refused = refusedWithoutRecord(run)
  let rows = (view?.rows ?? listed).map((candidate): ResumeToastRow => {
    const failure = failureFor(candidate.sessionId)
    if (!failure && refused.has(candidate.sessionId)) {
      return { candidate, state: 'needs-you', openOnly: true }
    }
    const status = view?.statusBySession.get(candidate.sessionId)
    // While chats resume, one outside their run still needs the person and keeps its own Resume.
    const state: ResumeToastRowState =
      status?.kind === 'resumed'
        ? 'resumed'
        : status?.kind === 'in-flight'
          ? 'resuming'
          : failure || status || phase !== 'offer'
            ? 'needs-you'
            : 'stopped'
    const held = phase === 'resuming' && status !== undefined && state === 'needs-you'
    // A failure record describes the last attempt; once a chat is resuming or resumed it is stale.
    const row =
      failure && state === 'needs-you' ? { candidate, state, failure } : { candidate, state }
    return held ? { ...row, held: true } : row
  })
  if (refused.size > 0) {
    const shown = new Set(rows.map((row) => row.candidate.sessionId))
    for (const { candidate } of run?.entries ?? []) {
      if (refused.has(candidate.sessionId) && !shown.has(candidate.sessionId)) {
        shown.add(candidate.sessionId)
        rows.push({ candidate, state: 'needs-you', openOnly: true })
      }
    }
  }
  // A retry replaced the run; what earlier runs resumed is still part of the report.
  const reported = new Set(rows.map((row) => row.candidate.sessionId))
  for (const candidate of run?.resumedBefore ?? []) {
    if (!reported.has(candidate.sessionId)) {
      reported.add(candidate.sessionId)
      rows.push({ candidate, state: 'resumed' })
    }
  }
  if (remote && run?.startedBy === 'launch' && phase === 'finished') {
    rows = rows.filter((row) => row.state !== 'resumed')
  }
  rows.sort((a, b) => ORDER[a.state] - ORDER[b.state])
  const count = (state: ResumeToastRowState) => rows.filter((row) => row.state === state).length
  const needsYou = count('needs-you')
  return {
    phase,
    rows,
    counts: {
      resumed: count('resumed'),
      resuming: count('resuming'),
      needsYou,
      failed: rows.filter((row) => row.state === 'needs-you' && (row.failure || row.openOnly))
        .length,
      total: rows.length
    },
    resumable: rows
      .filter(
        (row) =>
          (row.state === 'stopped' || row.state === 'needs-you') &&
          !row.openOnly &&
          resumableByDefault(row.failure)
      )
      .map((row) => row.candidate.sessionId),
    retryable: rows
      .filter(
        (row) =>
          row.state === 'needs-you' &&
          row.failure !== undefined &&
          !row.openOnly &&
          resumableByDefault(row.failure)
      )
      .map((row) => row.candidate.sessionId),
    interruptedByUpdate: rows.some((row) => row.candidate.trigger === 'update'),
    startedBy: run?.startedBy ?? null
  }
}

/** A settled run's refusals; the run view drops those the host filed no failure for. */
function refusedWithoutRecord(run: ResumeRun | null): ReadonlySet<string> {
  if (!run || run.inFlight) {
    return NO_REFUSALS
  }
  return new Set(
    (run.continued ?? [])
      .filter((entry) => entry.outcome === 'refused')
      .map((entry) => entry.sessionId)
  )
}

const NO_REFUSALS: ReadonlySet<string> = new Set()

function notIn(candidates: readonly ResumeCandidate[]) {
  const ids = new Set(candidates.map((candidate) => candidate.sessionId))
  return (failure: ResumeFailure) => !ids.has(failure.sessionId)
}
