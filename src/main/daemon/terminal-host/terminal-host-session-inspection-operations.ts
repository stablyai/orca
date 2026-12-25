import type { Session } from '../sessions/session'
import type { HostProcessInspection } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type {
  ConfirmShellForegroundRequest,
  ConfirmShellForegroundResult
} from '../protocol/daemon-foreground-process-protocol'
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

export async function observeForegroundOnlyInspection(args: {
  sessionId: string
  session: Session
  currentSession?: () => Session | undefined
  incarnationMatches: boolean
  authorityGeneration: string
  nextObservationEpoch: () => number
}): Promise<HostProcessInspection> {
  const requestedAt = Date.now()
  const sample = args.incarnationMatches
    ? await args.session.observeForeground()
    : { verdict: 'unverifiable' as const, reason: 'incarnation_mismatch' }
  const current =
    args.session.isAlive && (!args.currentSession || args.currentSession() === args.session)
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

export async function confirmTerminalHostShellForeground(
  sessions: ReadonlyMap<string, Session>,
  { sessionId, mouseTrackingOnly }: ConfirmShellForegroundRequest['payload']
): Promise<ConfirmShellForegroundResult> {
  const session = sessions.get(sessionId)
  if (session?.isAlive !== true) {
    return { confirmed: false }
  }
  const confirmed = await (mouseTrackingOnly === true
    ? session.confirmMouseTrackingStale()
    : session.confirmShellForeground())
  if (!confirmed || sessions.get(sessionId) !== session || !session.isAlive) {
    return { confirmed: false }
  }
  return mouseTrackingOnly === true ? { confirmed, mouseTrackingStale: true } : { confirmed }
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
  opts: { teardownSnapshot?: boolean }
): TakePendingOutputResult | null {
  if (!session || !session.isAlive) {
    return null
  }
  return session.takePendingOutput(includeSnapshot, opts)
}
