/** Classifies watch exits against fresh running lists and guest incarnation, publishing through onChange. Boot only for visible demand; background work waits for running evidence. Use monotonic timers and reverify after resume. */
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import { settleExitedDistroRunning } from './wsl-orcad-liveness-stopping-poll'
import { settleFailedSupervisedConnect } from './wsl-orcad-liveness-connect-failure'
import type {
  WslOrcadConnectIntent,
  WslOrcadConnectionStatus
} from '../connection/wsl-orcad-connection-status'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import { recoverWslOrcad, type WslOrcadRecoveryReason } from './wsl-orcad-liveness-recovery'
import { supervisedRecoveryContext } from './wsl-orcad-liveness-recovery-context'
import { confirmsRunning, gatherWslLivenessEvidence } from './wsl-orcad-liveness-evidence'
import { settleSupervisedExit } from './wsl-orcad-liveness-exit'
import {
  attachSupervisedWatch,
  defaultSchedule,
  ensureHolderQuietly,
  livenessRunningTarget,
  probeOrcadPort,
  recheckSupervisedArm,
  scheduleSupervisedHeartbeat,
  scheduleSupervisedVerify,
  subscribeWake
} from './wsl-orcad-liveness-monitor'
import {
  admitSupervisedConnect,
  forgetRefusalOnceOrcadProven,
  disarmSupervised,
  isSupervisedSettling,
  isWatchOrHolderExit,
  noteSupervisedExit,
  noteSupervisedLive,
  noteSupervisedReady,
  noteSupervisedRefusal,
  supervisedEntryFor,
  noteSupervisedLaunchRefusal,
  retireStoppedSupervised,
  WSL_ORCAD_HEARTBEAT_MS,
  type Supervised,
  type Trigger,
  type WslOrcadLivenessDependencies,
  type WslOrcadTimer
} from './wsl-orcad-liveness-state'
import {
  classifyWslOrcadLiveness,
  type WslLivenessEvidence,
  type WslLivenessVerdict
} from './wsl-orcad-liveness-verdict'

export class WslOrcadLivenessSupervisor {
  private readonly supervised = new Map<string, Supervised>()
  private readonly now: () => number
  private readonly schedule: (delayMs: number, task: () => void) => WslOrcadTimer
  private readonly heartbeatMs: number
  private readonly unsubscribePower: () => void
  private suspended = false

  constructor(private readonly deps: WslOrcadLivenessDependencies) {
    this.now = deps.monotonicNow ?? (() => performance.now())
    this.schedule = deps.schedule ?? defaultSchedule
    this.heartbeatMs = deps.heartbeatMs ?? WSL_ORCAD_HEARTBEAT_MS
    this.unsubscribePower = subscribeWake(deps.subscribePower, (suspended) => {
      this.suspended = suspended
      if (!suspended) {
        for (const entry of this.supervised.values()) {
          this.trigger(entry, { source: 'verify' })
        }
      }
    })
  }

  /** User-initiated (unless `requireRunning`), so it may boot the distro. Resolves once armed. */
  async connect(distro: string, options: WslOrcadConnectIntent = {}): Promise<WslOrcadConnection> {
    const entry = supervisedEntryFor(this.supervised, distro, this.now(), this.deps.random)
    admitSupervisedConnect(entry, Boolean(options.background))
    // Clear prior failures even if the bridge offer is unchanged.
    const reportReady = entry.busy || (entry.state !== null && entry.state !== 'ready')
    // Explicit connect supersedes pending recovery/rechecks and owns rearming.
    const generation = (entry.generation += 1)
    disarmSupervised(entry)
    // A no-boot connect is background work: its arm re-proves the distro runs, as recovery's does.
    const recheck = options.requireRunning ? this.deps.assertStillRunning : undefined
    let connection: WslOrcadConnection
    let deployed = false
    try {
      connection = await this.deps.manager.ensure(entry.distro, options)
      deployed = true
      if (entry.generation === generation) {
        entry.backoff.reset()
        await this.arm(entry, connection, recheck)
      }
    } catch (error) {
      noteSupervisedLaunchRefusal(entry, error, generation)
      await settleFailedSupervisedConnect(error, {
        current: () => entry.generation === generation,
        deployed,
        incumbent: this.deps.manager.get(entry.distro),
        armIncumbent: (incumbent) => this.arm(entry, incumbent, recheck),
        onStopped: () => this.onDistroStopped(entry),
        verify: () => this.trigger(entry, { source: 'verify' })
      })
      throw error
    }
    if (reportReady && entry.generation === generation) {
      this.publish(entry, { state: 'ready', census: null })
    }
    return connection
  }

  noteHolderExit(distro: string, exit: { code: number | null }): void {
    const entry = this.supervised.get(wslDistroHolderKey(distro))
    if (entry) {
      this.trigger(entry, { source: 'holder', code: exit.code })
    }
  }

  /**
   * The distro runs but orcad's port refused a desktop socket. A stop's own restart can hide the
   * exit from the watch, and each short refused socket would put off the next heartbeat.
   */
  noteBridgeRefused(distro: string, openedAt: number): void {
    const entry = this.supervised.get(wslDistroHolderKey(distro))
    if (entry && noteSupervisedRefusal(entry, openedAt)) {
      this.trigger(entry, { source: 'verify' })
    }
  }

  /** The refusal background work may not launch past (see admitSupervisedConnect). */
  heldLaunchRefusal(distro: string): Error | null {
    return this.supervised.get(wslDistroHolderKey(distro))?.launchRefusal ?? null
  }

  /** The user opened work on the host, or its distro stopped: the next relaunch may try again. */
  forgetLaunchRefusal(distro: string): void {
    const entry = this.supervised.get(wslDistroHolderKey(distro))
    if (entry) {
      entry.launchRefusal = null
    }
  }

  async stop(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    const entry = this.supervised.get(key)
    if (entry) {
      entry.generation += 1
      disarmSupervised(entry)
      this.supervised.delete(key)
    }
    await this.deps.manager.close(distro)
  }

  async dispose(): Promise<void> {
    this.unsubscribePower()
    await Promise.all([...this.supervised.values()].map((entry) => this.stop(entry.distro)))
  }

  /** A poll must wait for this distro's verdict rather than reconnect (see the helper). */
  isSettling(distro: string): boolean {
    return isSupervisedSettling(this.supervised.get(wslDistroHolderKey(distro)), this.now())
  }

  private publish(entry: Supervised, status: WslOrcadConnectionStatus): void {
    entry.state = status.state
    this.deps.manager.publish(entry.distro, status)
  }

  /**
   * Records who this orcad is and holds the watch; that identity anchors every later verdict.
   * `recheck` (recovery's arm) runs before the watch, the holder and the backoff reset.
   */
  private async arm(
    entry: Supervised,
    connection: WslOrcadConnection,
    recheck?: (distro: string) => Promise<void>
  ): Promise<void> {
    const generation = entry.generation
    const identity = await this.deps.readIdentity(entry.distro, connection.pid)
    // A newer connect owns the entry's identity and watch once it started.
    if (!(await recheckSupervisedArm(entry, recheck, generation))) {
      return
    }
    entry.expected = identity ?? { distroInstance: null, orcad: null }
    const watched = Boolean(entry.watch) || (await this.attachWatch(entry, connection)) === 'ready'
    // The watch's probe may be what the terminate killed: then no watch, ready state, holder or
    // backoff reset.
    if (!(await recheckSupervisedArm(entry, recheck, generation))) {
      return
    }
    noteSupervisedReady(entry, this.now(), watched || entry.expected.orcad !== null)
    if (!watched) {
      return entry.generation === generation ? this.scheduleVerify(entry) : undefined
    }
    forgetRefusalOnceOrcadProven(entry)
    // A holder that took the previous orcad's idle release just before this launch is gone now.
    await ensureHolderQuietly(this.deps.ensureHolder, entry.distro)
    // Do not overwrite the timer owned by a superseding connect.
    if (entry.generation === generation) {
      this.scheduleHeartbeat(entry)
    }
  }

  private attachWatch(entry: Supervised, connection: WslOrcadConnection) {
    return attachSupervisedWatch(
      entry,
      () => this.deps.openWatch(connection),
      (code) => this.trigger(entry, { source: 'bridge', code }),
      // Nothing proves orcad now: bring the next full check forward to the idle period.
      () => this.scheduleHeartbeat(entry)
    )
  }

  private scheduleHeartbeat(entry: Supervised): void {
    scheduleSupervisedHeartbeat(
      entry,
      this.schedule,
      this.now,
      this.heartbeatMs,
      this.trigger.bind(this, entry)
    )
  }

  private scheduleVerify(entry: Supervised): void {
    scheduleSupervisedVerify(entry, this.schedule, () => this.trigger(entry, { source: 'verify' }))
  }

  private trigger(entry: Supervised, trigger: Trigger): void {
    if (this.supervised.get(entry.key) !== entry || (this.suspended && trigger === 'heartbeat')) {
      return
    }
    noteSupervisedExit(entry, trigger, this.now())
    if (entry.busy) {
      // An exit or a re-verify outranks a heartbeat.
      if (entry.pending === null || trigger !== 'heartbeat') {
        entry.pending = trigger
      }
      return
    }
    entry.busy = true
    void this.run(entry, trigger)
      .catch((error: unknown) => console.warn(`[wsl] liveness of ${entry.distro} failed:`, error))
      .finally(() => {
        entry.busy = false
        const next = entry.pending
        entry.pending = null
        if (next) {
          this.trigger(entry, next)
        }
      })
  }

  private async run(entry: Supervised, trigger: Trigger): Promise<void> {
    const generation = entry.generation
    let running = await this.deps.readRunning(livenessRunningTarget(entry, trigger))
    if (entry.generation !== generation) {
      return
    }
    if (isWatchOrHolderExit(trigger) && confirmsRunning(running, entry.key)) {
      // Stopping distros can still appear running; exec into one could boot it again.
      const current = (): boolean => entry.generation === generation
      running = await settleExitedDistroRunning(entry, this.deps, current, this.now, this.schedule)
      if (!current()) {
        return
      }
    }
    if (trigger === 'heartbeat' && entry.watch?.proving() && confirmsRunning(running, entry.key)) {
      await ensureHolderQuietly(this.deps.ensureHolder, entry.distro)
      this.scheduleHeartbeat(entry)
      return
    }
    const evidence: WslLivenessEvidence = {
      trigger: trigger === 'heartbeat' ? { source: 'verify' } : trigger,
      running:
        running.status === 'confirmed'
          ? { status: 'confirmed', running: confirmsRunning(running, entry.key) }
          : { status: 'unavailable' },
      expected: entry.expected
    }
    const connection = this.deps.manager.get(entry.distro)
    await gatherWslLivenessEvidence(evidence, {
      readIdentity: () => this.deps.readIdentity(entry.distro, connection?.pid ?? null),
      probePort: () => probeOrcadPort(entry, connection, (held) => this.attachWatch(entry, held))
    })
    if (entry.generation === generation) {
      await this.act(entry, classifyWslOrcadLiveness(evidence))
    }
  }

  private async act(entry: Supervised, verdict: WslLivenessVerdict): Promise<void> {
    switch (verdict.kind) {
      case 'live': {
        noteSupervisedLive(entry)
        const connection = this.deps.manager.get(entry.distro)
        if (!entry.watch && connection) {
          await this.attachWatch(entry, connection)
        }
        if (entry.state !== 'ready') {
          this.publish(entry, { state: 'ready', census: null })
        }
        await ensureHolderQuietly(this.deps.ensureHolder, entry.distro)
        this.scheduleHeartbeat(entry)
        return
      }
      case 'unverifiable':
        // Lost contact is not death; retain surviving watches and recheck.
        if (entry.state !== 'unverifiable') {
          this.publish(entry, {
            state: 'unverifiable',
            reason: verdict.reason,
            terminals: 'unverifiable'
          })
        }
        this.scheduleVerify(entry)
        return
      case 'distro-stopped':
        return this.onDistroStopped(entry)
      case 'distro-restarted':
      case 'orcad-exited': {
        const { kind } = verdict
        const publish = (status: WslOrcadConnectionStatus) => this.publish(entry, status)
        const recover = () => this.recover(entry, kind)
        return settleSupervisedExit(entry, kind === 'distro-restarted', this.deps, publish, recover)
      }
    }
  }

  private onDistroStopped(entry: Supervised): Promise<void> {
    const publish = (status: WslOrcadConnectionStatus) => this.publish(entry, status)
    const verify = () => this.trigger(entry, { source: 'verify' })
    return retireStoppedSupervised(entry, this.deps, publish, verify)
  }

  private async recover(entry: Supervised, reason: WslOrcadRecoveryReason): Promise<void> {
    const generation = entry.generation
    const context = supervisedRecoveryContext(entry, this.deps, {
      now: this.now,
      schedule: this.schedule,
      publish: (status) => this.publish(entry, status),
      // A read `wsl --terminate` killed returns before its stop note: arm re-proves the distro runs.
      arm: (connection) => this.arm(entry, connection, this.deps.assertStillRunning)
    })
    const gated = await recoverWslOrcad(context, reason)
    if (gated && entry.generation === generation) {
      await this.act(entry, gated)
    } else if (entry.state === 'failed' && entry.generation === generation) {
      // Each dial into the dead server's bridge spawns wsl.exe; the next connect relistens.
      await this.deps.manager.retireListener(entry.distro)
    }
  }
}
