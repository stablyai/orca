import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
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
  historyManager: Pick<HistoryManager, 'closeSession'> | null
  sessions: DaemonPtySessions
  scheduler: Pick<DaemonPtyCheckpointScheduler, 'forget' | 'reset'>
  coldRestores: Pick<DaemonPtyColdRestores, 'dropPayload' | 'dropUnlessAsleep'>
  producers: Pick<DaemonPtyProducers, 'clearPauses' | 'forget'>
  focusTracker: Pick<DaemonPtyFocusTracker, 'forget' | 'reset'>
  recovery: Pick<DaemonPtyDaemonRecovery, 'clearSessionAwaitingRecovery' | 'reset'>
  events: Pick<DaemonPtyEventSubscriptions, 'eachExitListener'>
  readRunningWslDistros: ReadRunningWslDistros | undefined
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
    if (this.parts.historyManager && closeHistory) {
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

  /** A bridge pane whose distro went away is host loss: it keeps its tab and restorable history. */
  async finishWslBridgeExit(
    sessionId: string,
    exit: Omit<DaemonPtyRouterExitEvent, 'id'>,
    wslDistro: string,
    exitAt: number
  ): Promise<void> {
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
    // A spawn that replaced this incarnation meanwhile owns the session now.
    const current = this.parts.sessions.incarnations.get(sessionId)
    if (current !== undefined && current !== exit.incarnationId) {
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
