import { win32 as pathWin32 } from 'node:path'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import { isWslShellName } from '../../../shared/shell/launch/local-windows-terminal-runtime'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import type {
  HostProcessInspection,
  PtyChildProcessVerdict
} from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RemoteForegroundEvidence } from '../../../shared/terminal/pty/foreground/foreground-process-evidence'
import { getStrictProcessTableSnapshotWithAge } from '../../../shared/process-observation/tables/process-table-snapshot-reader'
import { resolveRemoteForegroundEvidence } from '../../providers/foreground/agent-process-batch'
import { unverifiableRemoteForegroundEvidence } from '../../providers/foreground/remote-evidence'
import type { Session } from '../sessions/session'
import { resolveSpawnFileForegroundFromRows } from '../pty-subprocess/spawn-file-foreground-process'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import {
  executableName,
  inspectSpawnFileChildProcessesFromRows,
  resolveLiveShellNameFromRows
} from '../pty-subprocess/spawn-file-child-processes'
import {
  clearSteadyStateAnchor,
  readAnchoredForeground,
  rememberSteadyStateAnchor
} from './terminal-host-steady-state-anchor'
import { SessionNotFoundError } from '../protocol/daemon-errors'
import {
  observeForegroundOnlyInspection,
  retiredIncarnationInspection
} from './terminal-host-session-inspection-operations'
import {
  paneActivity,
  readProvenIdleShell,
  rememberIdleShellProof
} from './terminal-host-idle-shell-proof'
import {
  steadyPollJudgesByJobMembership,
  type PtyProcessInspectionOptions
} from '../../providers/pty/process-inspection'

const WINDOWS_FOREGROUND_REFRESH_SETTLE_MS = 1_000
/** Longer than a cached census can lag: its 500 ms reuse window plus a slow scan. */
const WINDOWS_IDLE_PROOF_QUIET_MS = 5_000
/** Any `bin\\bash.exe`, without touching the disk; a direct MSYS bash just keeps its slow re-check too. */
const MAY_BE_GIT_BASH_LAUNCHER = /(?:^|\\)bin\\bash\.exe$/i

function mayBeGitBashLauncher(session: Pick<Session, 'shellPath'>): boolean {
  return MAY_BE_GIT_BASH_LAUNCHER.test(pathWin32.normalize(session.shellPath ?? ''))
}

async function inspectWindowsSteadyChildProcesses(args: {
  session: InspectableTerminalHostSession
  foregroundProcess: string | null
  steadyState?: boolean
  jobMembershipOnly?: boolean
  ignoreDetached?: boolean
  ignoreIdleNestedShells?: boolean
  signal?: AbortSignal
  proofEligible: boolean
}): Promise<PtyChildProcessVerdict> {
  const { session, foregroundProcess } = args
  if (
    args.ignoreIdleNestedShells === true &&
    (Boolean(session.wslDistro) ||
      isWslShellName(session.shellPath) ||
      isWslShellName(foregroundProcess ?? undefined))
  ) {
    // Windows cannot observe WSL guest processes; keep-awake leaves WSL unverifiable while close/teardown stays conservative.
    return 'unverifiable'
  }
  return await session.inspectChildProcesses(
    args.steadyState !== true,
    args.ignoreDetached === true,
    // A pane the proof refuses (wsl.exe, a command, Git Bash, a busy shell) keeps main's job-only read.
    steadyPollJudgesByJobMembership(args, foregroundProcess) ||
      (args.jobMembershipOnly === true &&
        !(
          foregroundProcess !== null &&
          isShellProcess(foregroundProcess) &&
          !mayBeGitBashLauncher(session) &&
          args.proofEligible
        )),
    undefined,
    args.signal,
    args.ignoreIdleNestedShells === true
  )
}

function resolveChildScanShellName(
  session: Pick<
    Session,
    'pid' | 'processNameIsSpawnFile' | 'shellIsRootChild' | 'shellPath' | 'getForegroundProcess'
  >,
  rows: readonly ProcessTableRow[],
  decidingRunningWork: boolean
): string | null {
  const configuredShell =
    !session.processNameIsSpawnFile && session.shellPath
      ? executableName(session.shellPath) || null
      : null
  const fallbackShell = configuredShell ?? session.getForegroundProcess({ rawFallback: true })
  if (decidingRunningWork) {
    return fallbackShell
  }
  return resolveLiveShellNameFromRows(rows, session.pid, fallbackShell, session.shellIsRootChild)
}

export type InspectableTerminalHostSession = Pick<
  Session,
  | 'isAlive'
  | 'incarnationId'
  | 'pid'
  | 'processNameIsSpawnFile'
  | 'shellIsRootChild'
  | 'hasLiveForegroundGroupReader'
  | 'hasRustPtyJob'
  | 'wslDistro'
  | 'shellPath'
  | 'outputChunks'
  | 'inputWrites'
  | 'lastActivityAt'
  | 'startupInputQueued'
  | 'getForegroundProcess'
  | 'confirmForegroundProcess'
  | 'settleForegroundRefresh'
  | 'inspectChildProcesses'
  | 'readForegroundGroup'
  | 'readForegroundGroupAsync'
  | 'observeForeground'
  | 'launchNote'
  | 'launchAgent'
>

export type TerminalHostProcessInspection = HostProcessInspection
export type TerminalHostProcessInspectionOptions = PtyProcessInspectionOptions & {
  /** Retain the inspected launch chain for an automatic teardown's final fence. */
  onIdleShellChain?: (pids: ReadonlySet<number>) => void
}

export type RetiredIncarnation = { incarnationId: string; code: number; expiresAt: number }

/** Cheap POSIX polls reuse anchored identity from per-pid reads; a mismatch escalates to full evidence capture. */
export type TerminalHostInspectionTier = 'full' | 'cheap'

export async function inspectTerminalHostProcess(args: {
  sessionId: string
  session: InspectableTerminalHostSession | null
  currentSession?: () => InspectableTerminalHostSession | undefined
  expectedIncarnationId?: string
  foregroundOnly?: boolean
  runningWorkSinceMs?: number
  signal?: AbortSignal
  onIdleShellChain?: (pids: ReadonlySet<number>) => void
  /** The caller is a self-correcting poll that only reads the process name, never evidence. */
  steadyState?: boolean
  /** Scan the POSIX process tree for shell children even on the node-pty fallback path. */
  scanChildProcesses?: boolean
  /** Keep-awake only: ignore idle interactive nested shell chains under the root shell. */
  ignoreIdleNestedShells?: boolean
  /** A steady poll from a pane tracking no agent; a proven idle macOS shell answers from its group. */
  jobMembershipOnly?: boolean
  ignoreDetached?: boolean
  includeForegroundCommandLines?: boolean
  retiredIncarnation?: RetiredIncarnation
  authorityGeneration: string
  nextObservationEpoch: () => number
  onTier?: (tier: TerminalHostInspectionTier) => void
}): Promise<TerminalHostProcessInspection> {
  args.signal?.throwIfAborted()
  const { sessionId, session, expectedIncarnationId, retiredIncarnation } = args
  if (!session || !session.isAlive) {
    if (
      retiredIncarnation &&
      retiredIncarnation.expiresAt > Date.now() &&
      expectedIncarnationId === retiredIncarnation.incarnationId
    ) {
      return retiredIncarnationInspection({
        sessionId,
        foregroundOnly: args.foregroundOnly,
        incarnationId: retiredIncarnation.incarnationId,
        code: retiredIncarnation.code,
        authorityGeneration: args.authorityGeneration,
        observationEpoch: args.nextObservationEpoch()
      })
    }
    throw new SessionNotFoundError(sessionId)
  }

  const incarnationMatches =
    !expectedIncarnationId || expectedIncarnationId === session.incarnationId
  if (args.foregroundOnly === true) {
    return observeForegroundOnlyInspection({
      sessionId,
      session,
      currentSession: args.currentSession,
      incarnationMatches,
      authorityGeneration: args.authorityGeneration,
      nextObservationEpoch: args.nextObservationEpoch
    })
  }
  const canProveIdleShell = !session.processNameIsSpawnFile || session.hasLiveForegroundGroupReader
  // Idle shell panes poll forever; a recent full capture plus the PTY's foreground group answers them in O(1).
  if (
    args.steadyState === true &&
    args.jobMembershipOnly === true &&
    incarnationMatches &&
    process.platform === 'darwin' &&
    canProveIdleShell
  ) {
    const shell = await readProvenIdleShell(
      session,
      () => !args.currentSession || args.currentSession() === session
    )
    if (shell !== null) {
      args.onTier?.('cheap')
      return {
        foregroundProcess: shell.name,
        hasChildProcesses: false,
        ...(shell.idle && !session.startupInputQueued() ? { idleShellProven: true as const } : {})
      }
    }
  }
  if (args.steadyState === true && incarnationMatches) {
    const anchored = await readAnchoredForeground(session)
    if (anchored !== null) {
      args.onTier?.('cheap')
      // A tty-less capture cannot supply fencing evidence to remote or restore consumers.
      return { foregroundProcess: anchored, hasChildProcesses: true }
    }
  }
  args.onTier?.('full')

  const windowsDecision = process.platform === 'win32' && args.steadyState !== true
  let foregroundProcess = windowsDecision ? null : session.getForegroundProcess()
  const decidingRunningWork = args.runningWorkSinceMs !== undefined
  const scanChildProcesses =
    session.processNameIsSpawnFile || decidingRunningWork || args.scanChildProcesses === true
  let childProcessEvidence: PtyChildProcessVerdict | undefined = scanChildProcesses
    ? 'unverifiable'
    : undefined
  let evidence: RemoteForegroundEvidence
  let idleShellProven = false
  let foregroundCommandLines: readonly string[] | undefined
  if (!incarnationMatches) {
    evidence = unverifiableRemoteForegroundEvidence(
      args,
      session.incarnationId,
      'incarnation_mismatch'
    )
  } else if (process.platform === 'win32') {
    if (decidingRunningWork) {
      // A job can miss guest work and packaged shells' children; a Git Bash census accepts any bash chain.
      if (
        !session.wslDistro &&
        !/(?:^|[\\/])WindowsApps[\\/]/i.test(session.shellPath ?? '') &&
        !isWslShellName(session.shellPath) &&
        !mayBeGitBashLauncher(session)
      ) {
        childProcessEvidence = await session.inspectChildProcesses(
          true,
          args.ignoreDetached === true,
          false,
          args.runningWorkSinceMs,
          args.signal
        )
      }
    } else {
      const activity = paneActivity(session)
      const readStartedAt = Date.now()
      // Steady polls of a pane in a job read the tracker, as node-pty panes do: a fresh read can stall the daemon.
      const onCommandLines = (lines: readonly string[] | undefined): void => {
        foregroundCommandLines = lines
      }
      if (windowsDecision || (session.processNameIsSpawnFile && !session.hasRustPtyJob)) {
        const confirmContext = !windowsDecision
          ? undefined
          : args.includeForegroundCommandLines === true
            ? { decision: true, onCommandLines }
            : { decision: true }
        foregroundProcess = await session.confirmForegroundProcess(confirmContext)
      } else {
        // The name lookup runs after the shell name is returned; an event read must carry its result,
        // because nothing re-reads once it lands.
        await session.settleForegroundRefresh(WINDOWS_FOREGROUND_REFRESH_SETTLE_MS)
        foregroundProcess = session.getForegroundProcess()
      }
      // Recent input, output or queued startup input already rules the proof out, so a census could not change the answer.
      const proofEligible =
        !session.startupInputQueued() &&
        readStartedAt - session.lastActivityAt > WINDOWS_IDLE_PROOF_QUIET_MS
      childProcessEvidence = await inspectWindowsSteadyChildProcesses({
        session,
        foregroundProcess,
        steadyState: args.steadyState,
        jobMembershipOnly: args.jobMembershipOnly,
        ignoreDetached: args.ignoreDetached,
        ignoreIdleNestedShells: args.ignoreIdleNestedShells,
        signal: args.signal,
        proofEligible
      })
      // A full census (escaped children included) is the only Windows proof; wsl.exe cannot prove its guest idle.
      // A cached census may predate recent input or output, so prove only a pane quiet since before it could start.
      idleShellProven =
        !args.ignoreIdleNestedShells &&
        childProcessEvidence === 'no-children' &&
        foregroundProcess !== null &&
        isShellProcess(foregroundProcess) &&
        // The Git Bash launcher's census accepts any bash chain, so a nested bash at work reads as idle there.
        !mayBeGitBashLauncher(session) &&
        proofEligible &&
        !session.startupInputQueued() &&
        paneActivity(session) === activity
    }
    // Windows cannot provide this POSIX evidence; avoid spawning an MSYS ps.exe console.
    evidence = unverifiableRemoteForegroundEvidence(
      args,
      session.incarnationId,
      'windows_ssh_foreground_unavailable'
    )
  } else {
    try {
      const activity = paneActivity(session)
      const snapshot = await getStrictProcessTableSnapshotWithAge(
        args.runningWorkSinceMs,
        args.signal
      )
      // A shared capture that started before the pane's latest input or output may predate a child it started.
      const capturedAfterActivity =
        Date.now() - snapshot.capturedAgeMs > session.lastActivityAt &&
        !session.startupInputQueued()
      idleShellProven =
        !decidingRunningWork &&
        canProveIdleShell &&
        rememberIdleShellProof(
          session,
          snapshot.rows,
          snapshot.capturedAgeMs,
          activity,
          capturedAfterActivity
        )
      if (scanChildProcesses) {
        const observed = resolveSpawnFileForegroundFromRows(snapshot.rows, session.pid)
        foregroundProcess = observed.available ? observed.processName : foregroundProcess
        childProcessEvidence = inspectSpawnFileChildProcessesFromRows(
          snapshot.rows,
          session.pid,
          resolveChildScanShellName(session, snapshot.rows, decidingRunningWork),
          decidingRunningWork
            ? {
                shellIsRootChild: session.shellIsRootChild,
                onIdleShellChain: args.onIdleShellChain
              }
            : undefined,
          !decidingRunningWork && args.ignoreIdleNestedShells === true
            ? { ignoreIdleNestedShells: true }
            : undefined
        )
        if (observed.available && observed.processName && !isShellProcess(observed.processName)) {
          childProcessEvidence = 'children'
        }
      }
      const captureCommandLines =
        args.includeForegroundCommandLines === true &&
        !decidingRunningWork &&
        args.steadyState !== true
      evidence = resolveRemoteForegroundEvidence(
        { rootPid: session.pid, fallbackProcess: foregroundProcess },
        {
          ptyId: sessionId,
          ptyIncarnationId: session.incarnationId,
          authorityGeneration: args.authorityGeneration,
          observationEpoch: args.nextObservationEpoch(),
          capturedAgeMs: snapshot.capturedAgeMs,
          platform: process.platform,
          ...(captureCommandLines
            ? { onCommandLines: (lines) => (foregroundCommandLines = lines) }
            : {})
        },
        snapshot.rows
      )
      if (!args.signal?.aborted) {
        await rememberSteadyStateAnchor(session, evidence, snapshot.rows)
      }
      idleShellProven &&= paneActivity(session) === activity
    } catch {
      args.signal?.throwIfAborted()
      idleShellProven = false
      evidence = unverifiableRemoteForegroundEvidence(
        args,
        session.incarnationId,
        'process_table_unreadable'
      )
      clearSteadyStateAnchor(session)
    }
  }
  if (!session.isAlive || (args.currentSession && args.currentSession() !== session)) {
    childProcessEvidence = 'unverifiable'
    evidence = unverifiableRemoteForegroundEvidence(args, session.incarnationId, 'session_changed')
    idleShellProven = false
    foregroundCommandLines = undefined
  }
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
    ...(idleShellProven ? { idleShellProven: true as const } : {}),
    ...(foregroundCommandLines ? { foregroundCommandLines } : {})
  }
}
