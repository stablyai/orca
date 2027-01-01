import type { Session } from '../sessions/session'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import type { HostProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot, TerminalSnapshotReadOptions } from '../protocol/terminal-snapshot'

export function retiredIncarnationInspection(args: {
  sessionId: string
  foregroundOnly?: boolean
  incarnationId: string
  code: number
  authorityGeneration: string
  observationEpoch: number
}): HostProcessInspection {
  return {
    foregroundProcess: null,
    hasChildProcesses: args.foregroundOnly === true,
    ...(args.foregroundOnly === true ? { childProcessEvidence: 'unverifiable' as const } : {}),
    foregroundProcessEvidence: {
      authorityGeneration: args.authorityGeneration,
      observationEpoch: args.observationEpoch,
      capturedAgeMs: 0,
      ptyId: args.sessionId,
      ptyIncarnationId: args.incarnationId,
      verdict: 'exited',
      reason: `pty_exit_${args.code}`
    }
  }
}

type ForegroundOnlySession = Pick<
  Session,
  'launchNote' | 'observeForeground' | 'isAlive' | 'launchAgent' | 'pid' | 'incarnationId'
>

export async function observeForegroundOnlyInspection(args: {
  sessionId: string
  session: ForegroundOnlySession
  currentSession?: () => ForegroundOnlySession | undefined
  incarnationMatches: boolean
  authorityGeneration: string
  nextObservationEpoch: () => number
}): Promise<HostProcessInspection> {
  const requestedAt = Date.now()
  const note = args.session.launchNote.current
  const sample = args.incarnationMatches
    ? await args.session.observeForeground()
    : { verdict: 'unverifiable' as const, reason: 'incarnation_mismatch' }
  const current =
    args.session.isAlive && (!args.currentSession || args.currentSession() === args.session)
  // Pin the first observed agent job. The last output at export may belong to a replacement.
  if (
    current &&
    note &&
    args.session.launchAgent &&
    sample.verdict === 'observed' &&
    sample.foregroundPgid &&
    sample.foregroundPgid !== args.session.pid &&
    recognizeAgentProcess(sample.processName)?.agent === args.session.launchAgent
  ) {
    args.session.launchNote.observeJob(note, sample.foregroundPgid)
  }
  return {
    foregroundProcess: current && sample.verdict === 'observed' ? sample.processName : null,
    hasChildProcesses: true,
    childProcessEvidence: 'unverifiable',
    foregroundObservation: {
      ptyId: args.sessionId,
      ptyIncarnationId: args.session.incarnationId,
      authorityGeneration: args.authorityGeneration,
      observationEpoch: args.nextObservationEpoch(),
      capturedAgeMs: Math.max(0, Date.now() - requestedAt),
      ...(current ? sample : { verdict: 'unverifiable' as const, reason: 'session_changed' })
    }
  }
}

export async function confirmTerminalHostForegroundProcess(
  session: Session | undefined,
  currentSession?: () => Session | undefined
): Promise<string | null> {
  if (!session || !session.isAlive) {
    return null
  }
  const result = await session.confirmForegroundProcess()
  return session.isAlive && (!currentSession || currentSession() === session) ? result : null
}

export async function confirmTerminalHostShell(
  sessions: ReadonlyMap<string, Session>,
  sessionId: string,
  proof: 'confirmShellForeground' | 'confirmMouseTrackingStale'
): Promise<boolean> {
  const session = sessions.get(sessionId)
  if (session?.isAlive !== true) {
    return false
  }
  const confirmed = await (proof === 'confirmShellForeground'
    ? session.confirmShellForeground()
    : session.confirmMouseTrackingStale())
  return confirmed && sessions.get(sessionId) === session && session.isAlive
}

export function getTerminalHostSnapshot(
  session: Session | undefined,
  opts: { scrollbackRows?: number }
): TerminalSnapshot | null {
  if (!session || !session.isAlive) {
    return null
  }
  return session.getSnapshot(opts)
}

export async function getSettledTerminalHostSnapshot(
  session: Session | undefined,
  opts: TerminalSnapshotReadOptions
) {
  if (!session || !session.isAlive) {
    return null
  }
  await session.settleShellOwnershipConfirmation()
  return opts.visibleProjection === true
    ? session.getVisibleProjection()
    : session.getSnapshot(opts)
}

export function getTerminalHostPartialEscapeTail(session: Session | undefined): string {
  if (!session || !session.isAlive) {
    return ''
  }
  return session.getPartialEscapeTailAnsi()
}

export function getTerminalHostAppliedSize(
  session: Session | undefined
): { cols: number; rows: number } | null {
  if (!session || !session.isAlive) {
    return null
  }
  return session.getAppliedSize()
}

export function takeTerminalHostPendingOutput(
  session: Session | undefined,
  includeSnapshot: boolean,
  opts: { teardownSnapshot?: boolean; overflowTail?: boolean }
): TakePendingOutputResult | null {
  if (!session || !session.isAlive) {
    return null
  }
  return session.takePendingOutput(includeSnapshot, opts)
}
