import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '../../../shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '../../../shared/shell/launch/local-windows-terminal-runtime'
import type { ProcessTableRow } from '../../../shared/process-observation/tables/process-table-snapshot'
import type { HostProcessInspection } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RemoteForegroundEvidence } from '../../../shared/terminal/pty/foreground/foreground-process-evidence'
import {
  resolveVerifiedPosixForegroundAgent,
  resolveVerifiedWindowsForegroundAgent
} from '../../providers/foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import type { Session } from '../sessions/session'

export async function observeTerminalHostForegroundOnly(args: {
  sessionId: string
  session: Session
  currentSession?: () => Session | undefined
  incarnationMatches: boolean
  authorityGeneration: string
  nextObservationEpoch: () => number
}): Promise<HostProcessInspection> {
  const { session, incarnationMatches } = args
  const requestedAt = Date.now()
  const sample = incarnationMatches
    ? await session.observeForeground()
    : { verdict: 'unverifiable' as const, reason: 'incarnation_mismatch' }
  const current = session.isAlive && (!args.currentSession || args.currentSession() === session)
  return {
    foregroundProcess: current && sample.verdict === 'observed' ? sample.processName : null,
    ...(current && sample.verdict === 'observed' && sample.verifiedForegroundAgent !== undefined
      ? { verifiedForegroundAgent: sample.verifiedForegroundAgent }
      : {}),
    hasChildProcesses: true,
    childProcessEvidence: 'unverifiable',
    foregroundObservation: {
      ptyId: args.sessionId,
      ptyIncarnationId: session.incarnationId,
      authorityGeneration: args.authorityGeneration,
      observationEpoch: args.nextObservationEpoch(),
      capturedAgeMs: Math.max(0, Date.now() - requestedAt),
      ...(current ? sample : { verdict: 'unverifiable' as const, reason: 'session_changed' })
    }
  }
}

export function buildUnverifiableEvidence(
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

export function foregroundNeedsExecutableVerification(foregroundProcess: string | null): boolean {
  if (!foregroundProcess) {
    return false
  }
  return (
    requiresVerifiedForegroundAgent(recognizeAgentProcess(foregroundProcess)?.agent) ||
    isAgentForegroundWrapperProcess(foregroundProcess)
  )
}

export async function resolveTerminalHostVerifiedWindowsForeground(
  session: Session,
  foregroundProcess: string | null,
  fresh: boolean
): Promise<TuiAgent | null | undefined> {
  if (!foregroundNeedsExecutableVerification(foregroundProcess)) {
    return undefined
  }
  if (session.wslDistro || isWslShellName(session.shellPath)) {
    return null
  }
  try {
    const rows = fresh ? await readWindowsProcessTableFresh() : await readWindowsProcessTable()
    return await resolveVerifiedWindowsForegroundAgent(rows, session.pid)
  } catch {
    return null
  }
}

export async function resolveTerminalHostVerifiedPosixForeground(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  foregroundProcess: string | null
): Promise<TuiAgent | null | undefined> {
  const verified = await resolveVerifiedPosixForegroundAgent(rows, rootPid)
  if (verified) {
    return verified
  }
  return foregroundNeedsExecutableVerification(foregroundProcess) ? null : undefined
}
