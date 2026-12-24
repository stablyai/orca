import { dirname } from 'node:path'
import type {
  AutomaticWorkMode,
  AutomaticWorkResumeResult,
  AutomaticWorkStatus,
  HostPressureLevel
} from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { ProcessGrowthTrip } from './process-growth-breaker'
import {
  AutomaticWorkRunMarker,
  automaticWorkMarkerPathFor
} from './automatic-work-run-marker-store'
import type { AutomaticWorkRequestType } from './daemon-automatic-work-protocol'
import { DaemonProcessGrowthMonitor, type RunawayTerminal } from './daemon-process-growth-monitor'
import { HostTerminalLedger, resolveMaxHostTerminals } from './host-terminal-ledger'
import { LegacyRestoreRecords, legacyRestoreRecordsPathFor } from './legacy-restore-records'
import type { HostTerminalPolicy } from './host-terminal-policy'
import { pauseRunawayTree } from './runaway-process-containment'
import { TerminalSpawnGate } from './terminal-spawn-gate'
import type { TerminalSpawnAdmissionMode } from './terminal-spawn-admission-mode'

type DaemonAutomaticWorkGuardOptions = {
  markerPath: string | undefined
  /** Where every daemon on this host shares its terminal count; undefined caps this one alone. */
  hostTerminalLedgerDir?: string | undefined
  terminalPolicy?: HostTerminalPolicy
  mode: TerminalSpawnAdmissionMode
  log: { log: (event: string, details: Record<string, unknown>) => void }
  listSessions: () => readonly { sessionId: string; pid: number | null }[]
  ownsEndpoint: () => boolean
  onProcessesPaused?: (sessionId: string) => void
  monitor?: DaemonProcessGrowthMonitor
}

export class DaemonAutomaticWorkGuard {
  readonly gate: TerminalSpawnGate
  private readonly marker: AutomaticWorkRunMarker
  private readonly legacyRestores: LegacyRestoreRecords
  private readonly monitor: DaemonProcessGrowthMonitor
  private pressurePausedSince: number | null = null
  private stopping = false

  constructor(private readonly options: DaemonAutomaticWorkGuardOptions) {
    this.marker = new AutomaticWorkRunMarker(options.markerPath, options.log, options.ownsEndpoint)
    this.legacyRestores = new LegacyRestoreRecords(
      options.markerPath ? legacyRestoreRecordsPathFor(options.markerPath) : undefined,
      options.log
    )
    this.monitor =
      options.monitor ??
      new DaemonProcessGrowthMonitor({
        listSessions: options.listSessions,
        recentAutomaticWork: () => this.gate.hasRecentAutomaticWork(),
        sampleWhenIdle: options.mode === 'enforce',
        onLevelChanged: (level) => this.onPressureChanged(level),
        onTrip: (trips) => this.onTrip(trips),
        onRunaway: (terminals) => this.pauseRunaways(terminals)
      })
    const policy = options.terminalPolicy
    this.gate = new TerminalSpawnGate({
      log: (event, details) => options.log.log(event, details),
      mode: options.mode,
      pressure: () => this.monitor.level,
      automaticWorkMode: () => this.automaticWorkMode(),
      armAutomaticWork: () => this.marker.arm(),
      legacyRestores: this.legacyRestores,
      resolveMaximum: policy ? () => policy.admissionMaximum() : undefined,
      hostTerminals: new HostTerminalLedger({
        dir: options.hostTerminalLedgerDir ?? null,
        maxTerminals: resolveMaxHostTerminals(),
        log: (event, details) => options.log.log(event, details)
      })
    })
  }

  /** Called once the daemon owns its endpoint. */
  start(): void {
    this.marker.open()
    this.monitor.start()
    this.gate.startHostTerminals()
  }

  /** Stop only after orderly disposal of all sessions. */
  stop(): void {
    this.stopping = true
    this.monitor.stop()
    this.gate.stopHostTerminals()
    this.marker.markCleanExit()
  }

  /** Record intentional exits that bypass session teardown, such as macOS login retirement. */
  recordOrderlyExit(): void {
    this.stopping = true
    this.monitor.stop()
    this.gate.stopHostTerminals()
    this.marker.markCleanExit()
  }

  /** Record external stop signals before teardown starts. */
  recordStopRequested(): void {
    this.marker.recordStopRequested()
  }

  async rebindPidPath(pidPath: string): Promise<void> {
    const nextMarkerPath = automaticWorkMarkerPathFor(pidPath)
    await this.marker.rebind(nextMarkerPath)
    await this.legacyRestores.rebind(legacyRestoreRecordsPathFor(nextMarkerPath))
  }

  status(): AutomaticWorkStatus {
    return {
      admission: this.options.mode,
      mode: this.automaticWorkMode(),
      legacyRestores: this.legacyRestores.list()
    }
  }

  handle(type: AutomaticWorkRequestType): AutomaticWorkStatus | AutomaticWorkResumeResult {
    return type === 'resumeAutomaticWork' ? this.resume() : this.status()
  }

  resume(): AutomaticWorkResumeResult {
    const before = this.automaticWorkMode()
    this.marker.resume()
    this.pressurePausedSince = null
    this.gate.onPressureChanged()
    return { ...this.status(), cleared: before.kind === 'paused' ? before : null }
  }

  private onPressureChanged(level: HostPressureLevel): void {
    this.options.log.log('process-growth-level', { level })
    this.gate.onPressureChanged()
  }

  private automaticWorkMode(): AutomaticWorkMode {
    const recorded = this.marker.mode
    if (recorded.kind === 'paused' || this.pressurePausedSince === null) {
      return recorded
    }
    return { kind: 'paused', reason: 'pressure', since: this.pressurePausedSince }
  }

  private onTrip(trips: readonly ProcessGrowthTrip[]): void {
    // Keep pressure pauses in memory for this run; pauseRunaways handles the processes already running.
    if (this.options.mode === 'enforce') {
      this.pressurePausedSince ??= Date.now()
    }
    this.options.log.log('process-growth-breaker-tripped', {
      trips: trips.map((trip) => ({
        scope: trip.scopeId === null ? 'host' : trip.scopeId.slice(-12),
        descendants: trip.descendants,
        growthPerSecond: trip.growthPerSecond
      }))
    })
  }

  private async pauseRunaways(terminals: readonly RunawayTerminal[]): Promise<void> {
    const { mode, markerPath, log } = this.options
    // macOS only: Windows has no SIGSTOP, and Linux start times move with the clock, so a later Resume could miss.
    if (mode !== 'enforce' || process.platform !== 'darwin' || !markerPath) {
      return
    }
    for (const { scopeId, risingSince } of terminals) {
      const scope = scopeId.slice(-12)
      try {
        const pause = await pauseRunawayTree({
          runtimeDir: dirname(markerPath),
          sessionId: scopeId,
          risingSince,
          rootPid: () =>
            this.options.listSessions().find(({ sessionId }) => sessionId === scopeId)?.pid ?? null,
          isStopping: () => this.stopping
        })
        if (pause) {
          log.log('runaway-processes-paused', { scope, ...pause })
          this.options.onProcessesPaused?.(scopeId)
        }
      } catch (error) {
        log.log('runaway-processes-pause-failed', {
          scope,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }
}
