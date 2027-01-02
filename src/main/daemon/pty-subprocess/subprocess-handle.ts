import { resizeNativePty } from '../../pty/resize-native-pty'
import { createDaemonPtyPhysicalOwner } from './daemon-pty-physical-owner'
import type { DisposableNativePty } from './native-pty-spawn'
import type * as pty from 'node-pty'
import type { RecognizedAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { readPtySlavePath } from '../../../shared/terminal/pty/native-process/pty-slave-line-discipline-echo'
import { signalPosixPtyForegroundGroup } from '../../pty/process-retirement/posix-pty-foreground-group'
import {
  observePtyForeground,
  readPtyForegroundGroup,
  ptyForegroundGroupReader
} from '../../pty/process-retirement/pty-master-foreground-observation'
import { readPtsName } from '../../pty/process-retirement/node-pty-pts-name'
import { terminatePtyJob } from '../../windows/windows-pty-job'
import { isValidPtySize } from '../protocol/daemon-pty-size'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { createPtyForegroundProcessTracker } from './foreground-process-tracker'
import { PtyPreListenerEvents } from './pre-listener-events'
import { ptyProcessNameIsSpawnFile } from './spawn-file-foreground-process'
import { inspectSpawnFileWindowsChildProcesses } from './spawn-file-child-processes'
import { errorMessage } from '../../../shared/errors/error-message'
import { runsOnWinpty, type ConptyStartupEvents } from './conpty-startup-input-reader'
import { extractRustPtySubprocessMeta } from './rust-pty-subprocess-meta'

export type DaemonPtyPhysicalOwner = ReturnType<typeof createDaemonPtyPhysicalOwner>

// Normal exit also retires the master first; let the exit report win before calling input closed.
export const MASTER_CLOSE_EXIT_GRACE_MS = 1_000

function hasAsyncForegroundGroupReader(proc: pty.IPty): proc is pty.IPty & {
  getForegroundProcessGroupAsync: NonNullable<SubprocessHandle['readForegroundGroupAsync']>
} {
  return (
    'getForegroundProcessGroupAsync' in proc &&
    typeof proc.getForegroundProcessGroupAsync === 'function'
  )
}

export function createDaemonPtySubprocessHandle(args: {
  process: pty.IPty
  physicalOwner?: DaemonPtyPhysicalOwner
  shellPath: string
  spawnCwd: string
  env: Record<string, string>
  startupCommandDeliveredInShellArgs: boolean
  reportsChildExitStatus: boolean
  requestedCwd?: string
  sessionId: string
  isAgent: boolean
  startupAgentRecognition: RecognizedAgentProcess | null
  /** Output buffered before this handle subscribed; replayed ahead of live events. */
  startupEvents?: ConptyStartupEvents
}): SubprocessHandle {
  const { reportsChildExitStatus, shellPath, process: proc } = args
  // node-pty exposes destroy at runtime but omits it from IPty.
  const nativeProc: DisposableNativePty = proc
  const physical = args.physicalOwner ?? createDaemonPtyPhysicalOwner(proc, args.shellPath)
  physical.observeExit()
  const events = new PtyPreListenerEvents()
  let dead = false
  // I/O failure is not exit evidence; keep termination and producer flow control available.
  let ioFailed = false
  let disposed = false
  let masterRetired = false
  let masterError: string | null = null
  let masterRetiredTimer: ReturnType<typeof setTimeout> | null = null
  let inputClosedNotified = false
  let inputClosedListener: ((reason: string, error?: unknown) => void) | null = null
  const notifyInputClosed = (reason: string, error?: unknown): void => {
    if (dead || inputClosedNotified) {
      return
    }
    inputClosedNotified = true
    inputClosedListener?.(reason, error)
  }
  const failIo = (operation: 'write' | 'resize', error: unknown): void => {
    ioFailed = true
    notifyInputClosed(`${operation}_failed`, error)
  }
  const clearMasterRetiredTimer = (): void => {
    if (masterRetiredTimer) {
      clearTimeout(masterRetiredTimer)
      masterRetiredTimer = null
    }
  }
  const foreground = createPtyForegroundProcessTracker({
    process: proc,
    shellPath: args.shellPath,
    cwd: args.requestedCwd,
    sessionId: args.sessionId,
    startupAgentRecognition: args.startupAgentRecognition,
    isDead: () => dead
  })

  const acceptData = (data: string): void => {
    foreground.recordOutput(data)
    events.acceptData(data)
  }
  args.startupEvents?.data.forEach(acceptData)
  proc.onData(acceptData)
  const retireMaster = (): void => {
    masterRetired = true
    if (dead || masterRetiredTimer) {
      return
    }
    masterRetiredTimer = setTimeout(() => {
      masterRetiredTimer = null
      notifyInputClosed(masterError ? `master_closed: ${masterError}` : 'master_closed')
    }, MASTER_CLOSE_EXIT_GRACE_MS)
    masterRetiredTimer.unref?.()
  }
  nativeProc.on?.('error', (error) => {
    // node-pty's own handler ran first; only errors that retired the master are input loss.
    if (nativeProc._writable === false) {
      masterError = errorMessage(error)
      retireMaster()
    }
  })
  nativeProc.on?.('close', retireMaster)
  // node-pty may have retired its master while Windows startup was confirmed, before these listeners.
  if (args.startupEvents && nativeProc._writable === false) {
    retireMaster()
  }
  const acceptExit = ({ exitCode, signal }: { exitCode: number; signal?: number }): void => {
    // Exit listeners may re-enter cleanup; retire signal authority before notifying them.
    dead = true
    clearMasterRetiredTimer()
    foreground.markDead()
    // Neutralize kill before an async socket-close SIGHUP can target a recycled PID.
    if (process.platform !== 'win32') {
      nativeProc.kill = () => {}
    }
    events.acceptExit(
      exitCode,
      physical.resolveExitCause({
        exitCode,
        signal,
        hostReportsChildExitStatus: reportsChildExitStatus
      })
    )
  }
  const exitSubscription = physical.onExit(acceptExit)

  const slavePath = readPtySlavePath(proc)
  const readForegroundGroup = ptyForegroundGroupReader(proc)
  const readForegroundGroupAsync: SubprocessHandle['readForegroundGroupAsync'] =
    process.platform !== 'win32' && hasAsyncForegroundGroupReader(proc)
      ? (options) => proc.getForegroundProcessGroupAsync(options)
      : undefined
  const rustPtyMeta = extractRustPtySubprocessMeta({ proc, ...args })
  return {
    pid: proc.pid,
    ...(rustPtyMeta ? { rustPtyMeta } : {}),
    processNameIsSpawnFile: ptyProcessNameIsSpawnFile(proc),
    ...(runsOnWinpty(proc) ? { resizeRedrawsOwnScreen: true } : {}),
    // Only the login(1) wrapper hides the shell's exit status, and it forks the shell as its child.
    shellIsRootChild: !reportsChildExitStatus,
    ...(process.platform === 'win32'
      ? {
          inspectChildProcesses: (
            fresh?: boolean,
            ignoreDetached?: boolean,
            jobMembershipOnly?: boolean,
            afterMs?: number,
            signal?: AbortSignal
          ) =>
            inspectSpawnFileWindowsChildProcesses(
              proc,
              shellPath,
              fresh,
              ignoreDetached,
              jobMembershipOnly,
              afterMs,
              signal
            )
        }
      : {}),
    shellPath: args.shellPath,
    shellCwd: args.spawnCwd,
    shellPathEnv: args.env.PATH,
    ...(slavePath ? { slavePath } : {}),
    ...(readForegroundGroup ? { readForegroundGroup } : {}),
    ...(readForegroundGroupAsync ? { readForegroundGroupAsync } : {}),
    ...(args.startupCommandDeliveredInShellArgs
      ? { startupCommandDeliveredInShellArgs: true }
      : {}),
    observeForeground: () => observePtyForeground(proc, () => !dead && !ioFailed && !masterRetired),
    getForegroundProcess: foreground.getForegroundProcess,
    confirmForegroundProcess: foreground.confirmForegroundProcess,
    confirmShellForeground: foreground.confirmShellForeground,
    // Windows proves the agent pid on a full read; POSIX reads carry it in their evidence instead.
    foregroundAgent: () => (process.platform === 'win32' ? foreground.cachedAgent() : null),
    pendingForegroundRefresh: foreground.pendingForegroundRefresh,
    write: (data): void | false => {
      if (dead || ioFailed || masterRetired) {
        return
      }
      try {
        const result: unknown = proc.write(data)
        if (rustPtyMeta && result === false) {
          return false
        }
      } catch (error) {
        failIo('write', error)
      }
    },
    ...(nativeProc.fencedWrite
      ? {
          fencedWrite: (expectedFgPgid: number, data: string) => {
            if (!dead && !ioFailed && !masterRetired) {
              try {
                nativeProc.fencedWrite?.(expectedFgPgid, data)
              } catch (error) {
                failIo('write', error)
              }
            }
          }
        }
      : {}),
    isInputClosed: () => dead || ioFailed || masterRetired,
    onInputClosed: (cb) => {
      inputClosedListener = cb
    },
    resize: (cols, rows, cell) => {
      if (dead || ioFailed || masterRetired || !isValidPtySize(cols, rows)) {
        return
      }
      try {
        resizeNativePty(proc, cols, rows, cell)
      } catch (error) {
        // ConPTY throws only once the root exits; its input pipe stays open while clients remain.
        if (process.platform !== 'win32' || runsOnWinpty(proc)) {
          failIo('resize', error)
        }
      }
    },
    // WindowsTerminal also wires _socket to the ConPTY conout pipe, so pausing backpressures the child.
    pause: () => {
      if (!dead) {
        try {
          proc.pause()
        } catch {}
      }
    },
    resume: () => {
      if (!dead) {
        try {
          proc.resume()
        } catch {}
      }
    },
    clear: () => {
      if (dead || ioFailed) {
        return
      }
      try {
        proc.clear()
      } catch {}
    },
    kill: () => {
      if (!dead) {
        physical.kill()
      }
    },
    terminateOwnedTree: () =>
      terminatePtyJob(proc, args.isAgent || foreground.cachedAgent() !== null),
    forceKill: (idleGuard) => {
      if (!dead) {
        return physical.forceKill(idleGuard)
      }
    },
    signal: (sig) => {
      if (dead) {
        return
      }
      if (nativeProc.signalProcess) {
        try {
          nativeProc.signalProcess(sig)
        } catch {}
        return
      }
      const signalRootPid = (): void => {
        try {
          process.kill(proc.pid, sig)
        } catch {}
      }
      // SIGWINCH belongs to the tty foreground group; destructive signals keep the root-pid target.
      if (sig === 'SIGWINCH') {
        void signalPosixPtyForegroundGroup(proc.pid, readPtsName(proc), sig, signalRootPid, {
          readForegroundGroup: () => readPtyForegroundGroup(proc),
          ownsRoot: () => !physical.hasExited()
        })
        return
      }
      signalRootPid()
    },
    onData: (cb) => events.onData(cb),
    onExit: (cb) => events.onExit(cb),
    detachWithoutKilling: () => {
      if (disposed) {
        return
      }
      disposed = true
      dead = true
      clearMasterRetiredTimer()
      inputClosedListener = null
      exitSubscription.dispose()
      events.clear()
      rustPtyMeta?.detachLocally()
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      dead = true
      clearMasterRetiredTimer()
      inputClosedListener = null
      exitSubscription.dispose()
      events.clear()
      physical.dispose()
    }
  }
}
