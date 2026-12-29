import {
  isProvenProcessExit,
  resolveUnreportedExitCause,
  UNVERIFIED_PROCESS_EXIT_CODE,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { isSystemSessionEnding } from '../../../crash-reporting/process-exits/expected-teardown-state'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { DaemonPtyCheckpointScheduler } from '../checkpointing/daemon-pty-checkpoint-scheduler'
import { logWslPaneDiagnostic } from '../wsl/daemon-wsl-diagnostic-log'
import {
  classifyWslPaneExit,
  WSL_DISTRO_LOSS_EXIT_CODE,
  type ReadRunningWslDistros
} from '../wsl/daemon-wsl-pane-exit'
import type { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import { createPtyExitPayload } from './daemon-pty-listener-emission'
import type { DaemonPtyProducers } from './daemon-pty-producers'
import type { DaemonPtySessions } from './daemon-pty-sessions'

type SessionExitsParts = {
  historyManager: Pick<HistoryManager, 'closeSession' | 'suspendSession'> | null
  sessions: DaemonPtySessions
  scheduler: Pick<DaemonPtyCheckpointScheduler, 'forget' | 'reset'>
  coldRestores: Pick<DaemonPtyColdRestores, 'dropPayload' | 'dropUnlessAsleep'>
  producers: Pick<DaemonPtyProducers, 'clearPauses' | 'forget'>
  focusTracker: Pick<DaemonPtyFocusTracker, 'forget' | 'reset'>
  recovery: Pick<DaemonPtyDaemonRecovery, 'clearSessionAwaitingRecovery' | 'reset'>
  events: Pick<DaemonPtyEventSubscriptions, 'eachExitListener'>
  readRunningWslDistros: ReadRunningWslDistros | undefined
  /** Undefined where the host cannot be asked whether it is going down. */
  readHostStopping: (() => Promise<boolean>) | undefined
}

function isUnrequestedExit({ code, cause }: Omit<DaemonPtyRouterExitEvent, 'id'>): boolean {
  return isProvenProcessExit(code) && cause?.kind !== 'operator_close'
}

function isCleanExit({ code, cause }: Omit<DaemonPtyRouterExitEvent, 'id'>): boolean {
  const reported = cause ?? resolveUnreportedExitCause(code)
  return reported.kind === 'exited' && reported.exitCode === 0
}

/**
 * DBG_TERMINATE_PROCESS: Windows ends console programs with it at shutdown, restart and sign-out,
 * seconds before it tells Orca. Ctrl+C, a closed console, taskkill and wsl.exe give other codes.
 */
const WINDOWS_SESSION_END_EXIT_CODE = 0x40010004

function isEndedByWindows(exit: Omit<DaemonPtyRouterExitEvent, 'id'>): boolean {
  return (
    exit.code === WINDOWS_SESSION_END_EXIT_CODE &&
    // The user's own `exit` in a guest shell that Windows then cut off.
    !(exit.cause?.kind === 'exited' && exit.cause.wslShellReportedExit)
  )
}

function isHostGoingDown(exit: Omit<DaemonPtyRouterExitEvent, 'id'>): boolean {
  return isHostShuttingDown() || isSystemSessionEnding() || isEndedByWindows(exit)
}

/** Settles sessions that ended on their own: state first, then everyone listening. */
export class DaemonPtySessionExits {
  constructor(private readonly parts: SessionExitsParts) {}

  clearExitedSessionState(
    sessionId: string,
    exitCode: number,
    expectedIncarnationId?: string,
    // Host loss leaves history unended, so the pane can still cold-restore (as after a crash).
    { closeHistory = true }: { closeHistory?: boolean } = {}
  ): void {
    if (!this.parts.sessions.inventory.retire(sessionId, expectedIncarnationId)) {
      return
    }
    this.parts.sessions.active.delete(sessionId)
    this.parts.sessions.inputClosed.delete(sessionId)
    this.parts.focusTracker.forget(sessionId)
    this.parts.recovery.clearSessionAwaitingRecovery(sessionId)
    this.parts.producers.forget(sessionId)
    this.parts.coldRestores.dropUnlessAsleep(sessionId)
    this.parts.scheduler.forget(sessionId)
    if (!closeHistory) {
      // Without its writer, neither a late close nor dispose can mark the history ended.
      this.parts.historyManager?.suspendSession(sessionId)
    } else if (this.parts.historyManager) {
      void this.parts.historyManager
        .closeSession(sessionId, exitCode)
        .catch((error) => console.warn('[history] closeSession failed:', sessionId, error))
    }
    this.parts.sessions.initialCwds.delete(sessionId)
    this.parts.sessions.wslDistros.delete(sessionId)
    this.parts.sessions.wslBootIdentity.forget(sessionId)
    this.parts.sessions.wslPaneKeys.delete(sessionId)
    this.parts.sessions.incarnations.delete(sessionId)
  }

  finishExit(sessionId: string, exit: Omit<DaemonPtyRouterExitEvent, 'id'>): void {
    const isHostLoss =
      exit.hostLost === true ||
      (exit.cause?.kind === 'unknown' && exit.cause.reason === 'host_lost')
    if (isHostLoss) {
      this.parts.sessions.hostLost.add(sessionId)
    }
    this.clearExitedSessionState(
      sessionId,
      exit.code,
      exit.incarnationId,
      isHostLoss ? { closeHistory: false } : undefined
    )
    this.parts.events.eachExitListener((listener) =>
      listener(createPtyExitPayload(sessionId, isHostLoss ? { ...exit, hostLost: true } : exit))
    )
  }

  /** A host going down is host loss, not the shell exiting: the pane keeps its tab and history. */
  finishObservedExit(sessionId: string, exit: Omit<DaemonPtyRouterExitEvent, 'id'>): void {
    const finish = (hostStopping: boolean): void => {
      if (!hostStopping) {
        this.finishExit(sessionId, exit)
        return
      }
      console.info(`[pty] keeping the pane of ${sessionId}: its host is going down`)
      this.finishExit(sessionId, {
        code: UNVERIFIED_PROCESS_EXIT_CODE,
        incarnationId: exit.incarnationId,
        hostLost: true,
        hostStopping: true
      })
    }
    if (!isUnrequestedExit(exit)) {
      finish(false)
      return
    }
    // A clean exit is nearly always the user's own, so it closes at once instead of asking systemd.
    const isGoingDown = isHostGoingDown(exit)
    if (isGoingDown || isCleanExit(exit) || !this.parts.readHostStopping) {
      finish(isGoingDown)
      return
    }
    const claimExit = this.holdExit(sessionId, exit)
    void this.parts.readHostStopping().then((stopping) => {
      if (claimExit()) {
        // systemd may tell this server to stop before it answers.
        finish(stopping || isHostShuttingDown())
      }
    })
  }

  /** Holds an exit while its host is checked; the claim fails once a respawn or another end took over. */
  private holdExit(sessionId: string, exit: Omit<DaemonPtyRouterExitEvent, 'id'>): () => boolean {
    this.parts.sessions.undecidedExits.set(sessionId, exit)
    return () => {
      const held = this.parts.sessions.undecidedExits.get(sessionId) === exit
      if (held) {
        this.parts.sessions.undecidedExits.delete(sessionId)
      }
      return held
    }
  }

  /** A bridge pane whose distro went away is host loss: it keeps its tab and restorable history. */
  async finishWslBridgeExit(
    sessionId: string,
    exit: Omit<DaemonPtyRouterExitEvent, 'id'>,
    wslDistro: string,
    exitAt: number
  ): Promise<void> {
    // Asking a WSL that Windows is stopping takes seconds, and it may still list the distro.
    if (isUnrequestedExit(exit) && isHostGoingDown(exit)) {
      this.finishObservedExit(sessionId, exit)
      return
    }
    const claimExit = this.holdExit(sessionId, exit)
    const verdict = await classifyWslPaneExit(
      wslDistro,
      exitAt,
      this.parts.readRunningWslDistros,
      () => this.parts.sessions.wslBootIdentity.rebootedSinceSpawn(sessionId, wslDistro)
    )
    // Lost, or booted again since the spawn, keeps the tab; an unanswered check reads as an exit.
    // The code shows a verify run which codes a terminate yields.
    const probeMs = Math.round(performance.now() - exitAt)
    logWslPaneDiagnostic(
      'wsl.bridge-exit',
      {
        console: `[pty] WSL bridge exit: ${verdict} (distro ${wslDistro}, code ${exit.code}, probe ${probeMs}ms)`,
        trace: `[pty] WSL bridge exit: ${verdict} (code ${exit.code}, probe ${probeMs}ms)`
      },
      { verdict, code: exit.code, probeMs }
    )
    if (!claimExit()) {
      return
    }
    if (verdict !== 'lost' && verdict !== 'rebooted') {
      this.finishExit(sessionId, exit)
      return
    }
    this.finishExit(sessionId, {
      code: WSL_DISTRO_LOSS_EXIT_CODE,
      incarnationId: exit.incarnationId,
      hostLost: true
    })
  }

  endSessionsAsHostLoss(ids: string[]): void {
    const exits = ids.map((id) => {
      const incarnationId = this.parts.sessions.incarnations.get(id)
      this.parts.sessions.hostLost.add(id)
      this.parts.sessions.undecidedExits.delete(id)
      this.clearExitedSessionState(id, -1, incarnationId, { closeHistory: false })
      return createPtyExitPayload(id, { code: -1, incarnationId, hostLost: true })
    })
    // State is settled for every session first, so one throwing listener cannot strand the rest.
    for (const exit of exits) {
      this.parts.events.eachExitListener((listener) => {
        try {
          listener(exit)
        } catch (error) {
          try {
            console.warn('[daemon] Host-loss exit listener failed:', exit.id, error)
          } catch {
            // Broken stderr must never block remaining host-loss exit notifications.
          }
        }
      })
    }
  }

  // Daemon shutdown suppresses exit fanout; notify panes before teardown so they stop writing to dead PTYs.
  fanoutSyntheticExits(
    code: number,
    exit: { replacedByRestart?: true; cause?: TerminalExitCause } = {}
  ): void {
    const ids = [...this.parts.sessions.active]
    this.parts.sessions.active.clear()
    this.parts.sessions.inventory.reset()
    this.parts.focusTracker.reset()
    this.parts.recovery.reset()
    this.parts.scheduler.reset()
    this.parts.producers.clearPauses()
    for (const id of ids) {
      this.parts.coldRestores.dropPayload(id)
      const payload = createPtyExitPayload(id, {
        code,
        incarnationId: this.parts.sessions.incarnations.get(id),
        ...exit
      })
      this.parts.sessions.incarnations.delete(id)
      this.parts.sessions.undecidedExits.delete(id)
      // Restart teardown clears activeSessionIds up front, so isolate each listener to notify remaining panes.
      this.parts.events.eachExitListener((listener) => {
        if (!exit.replacedByRestart) {
          listener(payload)
          return
        }
        try {
          listener(payload)
        } catch {
          // Keep restart exit fanout best-effort across remaining listeners and panes.
        }
      })
    }
  }
}
