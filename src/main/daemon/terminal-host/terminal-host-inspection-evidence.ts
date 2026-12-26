import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { clearSteadyStateAnchor } from './terminal-host-steady-state-anchor'
import { paneActivity } from './terminal-host-idle-shell-proof'
import type { PtyProcessInspectionOptions } from '../../providers/pty/process-inspection'
import { inspectSpawnFileChildProcessesFromRows } from '../pty-subprocess/spawn-file-child-processes'
import { getStrictProcessTableSnapshotWithAge } from '../../../shared/process-observation/tables/process-table-snapshot-reader'
import type { Session } from '../sessions/session'
import type { PtyChildProcessVerdict } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { HostShellLifecycleObservation } from '../../../shared/terminal-shell-lifecycle'
import type { RemoteForegroundEvidence } from '../../../shared/terminal/pty/foreground/foreground-process-evidence'

export async function observeShellLifecycle(
  args: {
    session: Session
    currentSession?: () => Session | undefined
    expectedIncarnationId?: string
    authorityGeneration: string
  },
  children: PtyChildProcessVerdict | undefined,
  generation: number | undefined
): Promise<HostShellLifecycleObservation> {
  const { session } = args
  const incarnationMatches =
    !args.expectedIncarnationId || args.expectedIncarnationId === session.incarnationId
  return {
    ...(await session.shellLifecycle.observe(
      incarnationMatches &&
        session.isAlive &&
        (!args.currentSession || args.currentSession() === session)
        ? (children ?? 'unverifiable')
        : 'unverifiable',
      generation
    )),
    ptyIncarnationId: session.incarnationId,
    authorityGeneration: args.authorityGeneration,
    ...(!incarnationMatches
      ? { phase: 'unknown' as const, confidence: 'none' as const, reason: 'incarnation-mismatch' }
      : {}),
    ...(!session.isAlive || (args.currentSession && args.currentSession() !== session)
      ? { phase: 'unknown' as const, confidence: 'none' as const, reason: 'session-changed' }
      : {})
  }
}

export function unverifiableEvidence(
  args: {
    sessionId: string
    authorityGeneration: string
    nextObservationEpoch: () => number
  },
  session: Session,
  reason: string
): RemoteForegroundEvidence {
  return {
    authorityGeneration: args.authorityGeneration,
    observationEpoch: args.nextObservationEpoch(),
    capturedAgeMs: 0,
    ptyId: args.sessionId,
    ptyIncarnationId: session.incarnationId,
    verdict: 'unverifiable',
    reason
  }
}

export async function captureProcessTableForShellLifecycle(
  options: Pick<
    PtyProcessInspectionOptions,
    'includeShellLifecycle' | 'runningWorkSinceMs' | 'signal'
  >,
  pid: number
) {
  if (options.includeShellLifecycle !== true) {
    return {
      ...(await getStrictProcessTableSnapshotWithAge(options.runningWorkSinceMs, options.signal)),
      lifecycleChildren: undefined
    }
  }
  const started = Date.now()
  const snapshot = await getStrictProcessTableSnapshotWithAge(
    Math.max(started, options.runningWorkSinceMs ?? started),
    options.signal
  )
  return {
    ...snapshot,
    lifecycleChildren: inspectSpawnFileChildProcessesFromRows(snapshot.rows, pid, 'bash')
  }
}

export function fenceShellLifecycleInspection(
  args: Parameters<typeof unverifiableEvidence>[0] & {
    session: Session
    currentSession?: () => Session | undefined
    activity: number | undefined
  },
  result: {
    foregroundProcess: string | null
    childProcessEvidence: PtyChildProcessVerdict | undefined
    evidence: RemoteForegroundEvidence
    foregroundCommandLines: readonly string[] | undefined
    idleShellProven: boolean
    shellLifecycle: HostShellLifecycleObservation | undefined
  }
) {
  const { session } = args
  const sessionChanged =
    !session.isAlive || (args.currentSession && args.currentSession() !== session)
  if (sessionChanged || (args.activity !== undefined && paneActivity(session) !== args.activity)) {
    result.foregroundProcess = null
    result.childProcessEvidence = 'unverifiable'
    result.evidence = unverifiableEvidence(
      args,
      session,
      sessionChanged ? 'session_changed' : 'activity_changed'
    )
    result.foregroundCommandLines = undefined
    result.idleShellProven = false
    clearSteadyStateAnchor(session)
    if (result.shellLifecycle?.phase === 'prompt') {
      result.shellLifecycle = {
        ...result.shellLifecycle,
        phase: 'unknown',
        confidence: 'none',
        reason: 'activity-changed'
      }
    }
  }
  const {
    foregroundProcess,
    childProcessEvidence,
    evidence,
    idleShellProven,
    shellLifecycle,
    foregroundCommandLines
  } = result
  const nonShellForeground = foregroundProcess !== null && !isShellProcess(foregroundProcess)
  // Agent-only evidence must not erase an ordinary foreground command.
  const ordinaryForeground =
    nonShellForeground && !recognizeAgentProcess(foregroundProcess) ? foregroundProcess : null
  return {
    foregroundProcess:
      evidence.verdict === 'live'
        ? (evidence.processName ?? ordinaryForeground)
        : foregroundProcess,
    hasChildProcesses:
      childProcessEvidence === undefined
        ? nonShellForeground
        : childProcessEvidence !== 'no-children',
    ...(childProcessEvidence === undefined ? {} : { childProcessEvidence }),
    foregroundProcessEvidence: evidence,
    ...(shellLifecycle ? { shellLifecycle } : {}),
    ...(idleShellProven ? { idleShellProven: true as const } : {}),
    ...(foregroundCommandLines ? { foregroundCommandLines } : {})
  }
}
