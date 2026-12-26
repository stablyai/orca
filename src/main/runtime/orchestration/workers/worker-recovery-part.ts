import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import type {
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import * as LazyTerminalIo from '../../construction/lazy-runtime-terminal-io'
import { getPublicSshState } from '../../hosts/platform-probe/public-ssh-state'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import { terminalLastOutput } from '../../terminal/output/tail/terminal-tail-read'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { LegacyWorkerTerminalRecoveryResult } from '../terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { continueChatsAfterRestoration } from './restart-resume/restart-chat-continuation'
import type { PaneRestartOwner } from './restart-resume/restart-resume-holds'
import type { TerminalWorkerRestartOffers } from './restart-resume/terminal-worker-restart-offers'
import type {
  WorkerAccountSwitchChange,
  WorkerAccountSwitchOutcome
} from './restart-resume/terminal-worker-restart-resume'
import type { WorkerRecovery, WorkerRecoveryDeps } from './worker-recovery-contract'
import { createWorkerRecoveryControls } from './worker-recovery-controls'

export class WorkerRecoveryPart implements WorkerRecovery {
  readonly lostWorkerReport: WorkerRecovery['lostWorkerReport']
  readonly legacyWorkerRecoveryPersistence: WorkerRecovery['legacyWorkerRecoveryPersistence']
  readonly legacyWorkerRecovery: WorkerRecovery['legacyWorkerRecovery']
  readonly terminalWorkerRestartResume: WorkerRecovery['terminalWorkerRestartResume']
  /** Offered terminal workers, shown and acted on beside the cut chats' restart offers. */
  readonly terminalWorkerRestartOffers: TerminalWorkerRestartOffers

  private readonly controls: ReturnType<typeof createWorkerRecoveryControls>

  constructor(private readonly deps: WorkerRecoveryDeps) {
    const { records, workers } = deps
    this.lostWorkerReport = {
      reportDeps: workers.workerTurnStopReportDeps,
      lastOutput: async (ptyId) =>
        terminalLastOutput(records.ptysById.get(ptyId)) ??
        (await LazyTerminalIo.loadTerminalHistoryLastOutput(ptyId))
    }
    this.controls = createWorkerRecoveryControls(deps, {
      lostWorkerReport: this.lostWorkerReport,
      reconcileLegacyWorkerTerminals: (options) => this.reconcileLegacyWorkerTerminals(options),
      refreshRestoredOrchestrationAuthority: (connectionId) =>
        this.refreshRestoredOrchestrationAuthority(connectionId)
    })
    this.legacyWorkerRecoveryPersistence = this.controls.persistence
    this.legacyWorkerRecovery = this.controls.sweep
    this.terminalWorkerRestartResume = this.controls.restartResume
    this.terminalWorkerRestartOffers = this.controls.offers
  }

  /** Its coordinator moves this resting worker to another account: it resumes there and goes on once. */
  resumeWorkerOnSwitchedAccount(
    dispatchId: string,
    change: WorkerAccountSwitchChange
  ): Promise<WorkerAccountSwitchOutcome> {
    return this.terminalWorkerRestartResume.resumeOnSwitchedAccount(dispatchId, change, () =>
      this.deps.workers.failLostRestartWorker(dispatchId)
    )
  }

  // After a restart

  continueAfterStartupRestoration(restoration: Promise<void>): Promise<void> {
    return continueChatsAfterRestoration(this.deps, restoration)
  }

  /** Once per start, after restored terminal authority: tell coordinators about workers that
   *  stopped while Orca was down, or that this start did not continue. */
  reportWorkerStopsAcrossRestartOnce(): Promise<void> {
    return this.controls.stopReports.reportOnce()
  }

  async reconcileLegacyWorkerTerminals(
    options: { connectionId?: string; materializeRenderer?: boolean } = {}
  ): Promise<LegacyWorkerTerminalRecoveryResult> {
    return this.legacyWorkerRecovery.reconcile(options)
  }

  async refreshRestoredOrchestrationAuthority(connectionId: string | null = null): Promise<void> {
    const { host, chats, registry, catalog } = this.deps
    if (connectionId === null) {
      // Until restart leases are reconciled, a chat worker that died with the last run reads as unverifiable.
      await chats.prepareStructuredAgentSessionStartupRestoration().catch((error: unknown) => {
        console.warn('[orchestration] chat worker restart reconcile failed', error)
      })
      if (!host.inputs.canRecoverPersistentLocalPtys()) {
        return
      }
    }
    const inventory = await registry().refreshRecordsWithInventory(
      [...(await catalog.getResolvedWorktreeMap()).values()],
      null,
      undefined,
      connectionId
    )
    if (!inventory) {
      throw new Error('terminal_liveness_unavailable')
    }
  }

  adoptTerminalOrphans(
    request: RuntimeTerminalOrphanAdoptionRequest
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    return this.controls.orphans.adopt(request)
  }

  // Panes restarted in place

  paneRestartDispatchId(paneKey: string): string | null | undefined {
    return this.controls.paneHolds.dispatchIdOf(paneKey)
  }

  capturePaneRestartWorker(pane: AutomaticSwitchTerminalPane): PaneRestartWorker {
    return this.controls.paneHolds.capture(pane)
  }

  holdWorkerAcrossRestart(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: string,
    paneKey: string,
    owner?: PaneRestartOwner
  ): (() => void) | null | undefined {
    return this.controls.paneHolds.hold(pty, incarnationId, paneKey, owner)
  }

  // Connections lost and regained

  /** Main's SSH handlers bypass runtime methods, so they need a client-event entrypoint. */
  notifySshStateChanged(targetId: string, state: SshConnectionState): void {
    const { catalog, events } = this.deps
    this.controls.sshRelays.supersede(targetId)
    catalog.invalidateSshWorktreeScanCache(targetId)
    if (state.status !== 'connected') {
      this.legacyWorkerRecovery.cancelScope(`ssh:${targetId}`)
    }
    events.emitClientEvent({ type: 'sshStateChanged', targetId, state: getPublicSshState(state)! })
  }

  notifySshRelayReady(targetId: string): void {
    this.controls.sshRelays.start(targetId)
  }

  /** The local provider lost this PTY's endpoint; main re-attaches it so its output and input resume. */
  notePtyEndpointLoss(ptyId: string, lostConnection?: number): void {
    const { output, ptyHost } = this.deps
    // A live connection that refused input dropped no stream, so nothing was detached.
    if (lostConnection !== undefined) {
      output.outputSequences.noteEndpointLoss(ptyId, lostConnection)
    }
    ptyHost.mainDaemonAttachments.noteEndpointLoss(ptyId)
  }
}
