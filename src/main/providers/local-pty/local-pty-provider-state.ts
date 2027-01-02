import type { WslGuestRoot } from '../../../shared/shell/wsl/wsl-guest-root-marker'
import type * as pty from 'node-pty'
import type { ManagedShellLifecycle } from '../../managed-shell-lifecycle'
import type { PhysicalExitTracker } from '../../../shared/process-observation/physical-exit-tracker'
import type { PtyStartupIngress } from '../../../shared/terminal/pty/ingress/pty-startup-ingress'
import type { IPtyProvider } from '../pty/provider-contract'
import type { PtyDataEvent } from '../pty/events'
import { getSpawnedShellName, normalizeLocalCallerSessionId } from './local-pty-launch-context'
import { mintPtySessionId } from '../../daemon/sessions/pty-session-id'

export type PtyShutdownOperation = {
  promise: Promise<void>
  immediate: boolean
  rootSignalled: boolean
  proc: pty.IPty
}

export type PendingLocalPtySpawn = {
  cancellation: AbortController
}

export type DataCallback = (payload: PtyDataEvent) => void

export type ExitCallback = Parameters<IPtyProvider['onExit']>[0]

export const ptyProcesses = new Map<string, pty.IPty>()
export const ptyIncarnations = new Map<string, string>()
/** Exact local PTY incarnations stopped by daemon restart so their panes arm restart replacement. */
export const ptyReplacedByRestartIncarnations = new Map<string, string>()

export function markLocalPtyReplacedByRestart(id: string): string | null {
  const incarnationId = ptyIncarnations.get(id)
  if (!incarnationId) {
    return null
  }
  ptyReplacedByRestartIncarnations.set(id, incarnationId)
  return incarnationId
}

export function clearLocalPtyReplacedByRestart(id: string, incarnationId: string | null): void {
  if (incarnationId !== null && ptyReplacedByRestartIncarnations.get(id) === incarnationId) {
    ptyReplacedByRestartIncarnations.delete(id)
  }
}
// Why: agent sessions always sweep descendant trees; plain terminals preserve nohup children except on immediate win32 shutdown.
export const ptyAgentSessionIds = new Set<string>()
// Why: descendant capture is async, so reattach/duplicate shutdown must wait for the original owner, not return a dying PTY.
export const ptyShutdownOperations = new Map<string, PtyShutdownOperation>()
export const pendingLocalPtySpawns = new Map<string, Set<PendingLocalPtySpawn>>()
// Why the full path: the shell proof must tell Git Bash's `bin\bash.exe` launcher from `usr\bin\bash.exe`.
export const ptyShellPath = new Map<string, string>()
export const ptyAgentForegroundContextPaths = new Map<string, string[]>()
// Preserve recognized identity across degraded scans; pid anchors it and at bounds unanchored job evidence.
// POSIX steady stores the proven pane fingerprint and node-pty name for cheap revalidation.
export const ptyLastRecognizedForeground = new Map<
  string,
  {
    name: string
    pid: number | null
    at: number
    steady?: { fingerprint: string; fallbackProcess: string | null } | null
  }
>()
export const ptyTerminalHandle = new Map<string, string>()
export const ptyWorktreeId = new Map<string, string>()
export const ptyInitialCwd = new Map<string, string>()
export const ptyShellLifecycles = new Map<string, ManagedShellLifecycle>()
// Why: reattach carries current settings, not the live process's launch context; keep the first creator's WSL/native identity.
export const ptyWslDistroById = new Map<string, string | null>()
/** A WSL PTY's guest root shell, from its launch output; dies with this PTY. */
export const ptyWslGuestRootById = new Map<string, WslGuestRoot>()
/** What ends one PTY, and how far its end has come. */
export type LocalPtyEnding = {
  // Why: node-pty callbacks dispose before env teardown, but onExit separately owns physical-exit proof during termination.
  disposables: { dispose: () => void }[] | undefined
  exitDisposable: { dispose: () => void } | undefined
  cleanup: (() => void) | undefined
  terminationMode: 'graceful' | 'force' | undefined
  /** Only a reload's orphan sweep is ending it: nobody asked to close it. */
  isOrphanSweep: boolean
  forceKillTimer: ReturnType<typeof setTimeout> | undefined
}
export const ptyEndings = new Map<string, LocalPtyEnding>()
export const ptyPhysicalExits = new Map<string, PhysicalExitTracker>()
// macOS TCC wrapper status is not the shell/agent exit status (STA-4536).
export const ptyReportsChildExitStatus = new Map<string, boolean>()

let loadGeneration = 0
export const ptyLoadGeneration = new Map<string, number>()

export const dataListeners = new Set<DataCallback>()
export const exitListeners = new Set<ExitCallback>()
export const startupIngressByPty = new Map<string, PtyStartupIngress>()

/** Only for a PTY that is starting or still tracked; `clearPtyState` removes what this creates. */
export function ensurePtyEnding(id: string): LocalPtyEnding {
  let ending = ptyEndings.get(id)
  if (!ending) {
    ending = {
      disposables: undefined,
      exitDisposable: undefined,
      cleanup: undefined,
      terminationMode: undefined,
      isOrphanSweep: false,
      forceKillTimer: undefined
    }
    ptyEndings.set(id, ending)
  }
  return ending
}

export function disposePtyListeners(id: string): void {
  const ending = ptyEndings.get(id)
  if (ending?.disposables) {
    for (const d of ending.disposables) {
      d.dispose()
    }
    ending.disposables = undefined
  }
}

export function disposePtyExitListener(id: string): void {
  const ending = ptyEndings.get(id)
  if (ending) {
    ending.exitDisposable?.dispose()
    ending.exitDisposable = undefined
  }
}

export function clearLocalPtyForceKillTimer(id: string): void {
  const ending = ptyEndings.get(id)
  if (ending) {
    clearTimeout(ending.forceKillTimer)
    ending.forceKillTimer = undefined
  }
}

export function runPtyCleanup(id: string): void {
  const ending = ptyEndings.get(id)
  const cleanup = ending?.cleanup
  if (!ending || !cleanup) {
    return
  }
  ending.cleanup = undefined
  cleanup()
}

export function getPtyShellName(id: string): string | undefined {
  const shellPath = ptyShellPath.get(id)
  return shellPath === undefined ? undefined : getSpawnedShellName(shellPath)
}

export function restoreTerminationMode(
  id: string,
  proc: pty.IPty,
  expectedMode: 'graceful' | 'force',
  previousMode: 'graceful' | 'force' | undefined
): boolean {
  const ending = ptyEndings.get(id)
  if (ptyProcesses.get(id) !== proc || ending?.terminationMode !== expectedMode) {
    return false
  }
  ending.terminationMode = previousMode
  return true
}

export function clearPtyState(id: string): void {
  clearLocalPtyForceKillTimer(id)
  runPtyCleanup(id)
  disposePtyListeners(id)
  disposePtyExitListener(id)
  ptyProcesses.delete(id)
  ptyIncarnations.delete(id)
  ptyShellLifecycles.delete(id)
  ptyAgentSessionIds.delete(id)
  ptyShellPath.delete(id)
  ptyAgentForegroundContextPaths.delete(id)
  ptyLastRecognizedForeground.delete(id)
  ptyTerminalHandle.delete(id)
  ptyWorktreeId.delete(id)
  ptyInitialCwd.delete(id)
  ptyWslDistroById.delete(id)
  ptyWslGuestRootById.delete(id)
  ptyLoadGeneration.delete(id)
  ptyEndings.delete(id)
  ptyReportsChildExitStatus.delete(id)
  ptyPhysicalExits.delete(id)
}

export function allocatePtyId(sessionId: string | undefined, worktreeId?: string): string {
  const requested = normalizeLocalCallerSessionId(sessionId)
  if (requested) {
    return requested
  }
  let id: string
  do {
    id = mintPtySessionId(worktreeId)
  } while (ptyProcesses.has(id))
  return id
}

export function getLoadGeneration(): number {
  return loadGeneration
}

export function advanceLoadGeneration(): number {
  return ++loadGeneration
}

export function resetLoadGeneration(): void {
  loadGeneration = 0
}
