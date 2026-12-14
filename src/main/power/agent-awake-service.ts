import { powerMonitor, powerSaveBlocker } from 'electron'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeMode,
  type ComputerAwakeStatus
} from '../../shared/app-lifecycle/computer-awake-mode'
import { LinuxLidSleepAssertion } from './linux-lid-sleep-assertion'
import { MacosSystemSleepAssertion } from './macos-system-sleep-assertion'
import { AgentAwakeStatusLease, type AgentAwakeStatus } from './agent-awake-status-lease'

/** A pane working on a WSL host, stamped with this machine's receipt time, never the host's clock. */
export type WslHostAwakeStatus = { paneKey: string; receivedAt: number; monitoring?: boolean }

type PowerSaveBlocker = {
  start: (type: 'prevent-app-suspension' | 'prevent-display-sleep') => number
  stop: (id: number) => void
  isStarted: (id: number) => boolean
}

type PlatformAwakeAssertion = {
  start: (reason: string) => boolean | void
  stop: (reason: string) => void
  dispose: () => void
}

type PowerMonitorEventSource = {
  on: (event: 'resume', listener: () => void) => void
  off: (event: 'resume', listener: () => void) => void
}

type Logger = Pick<Console, 'debug' | 'warn'>

type AgentAwakeServiceOptions = {
  blocker?: PowerSaveBlocker
  linuxAssertion?: PlatformAwakeAssertion
  logger?: Logger
  macosAssertion?: PlatformAwakeAssertion
  now?: () => number
  platform?: NodeJS.Platform
  powerMonitor?: PowerMonitorEventSource | null
}

export class AgentAwakeService {
  private mode: ComputerAwakeMode = 'off'
  private blockedByTeam = false
  private blockerIds: number[] = []
  // Why separate from published active: a failing blocker must not be retried on every hook heartbeat.
  private blockRequested = false
  private readonly statusListeners = new Set<(status: ComputerAwakeStatus) => void>()
  private lastPublishedStatus: ComputerAwakeStatus | null = null
  private readonly blocker: PowerSaveBlocker
  private readonly linuxAssertion: PlatformAwakeAssertion
  private readonly logger: Logger
  private readonly macosAssertion: PlatformAwakeAssertion
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  private readonly statusLease: AgentAwakeStatusLease
  // Why separate: WSL-host agents report through their host's session stream, not the local hook server.
  private readonly wslHostStatusLease: AgentAwakeStatusLease
  private readonly wslHostKeysByEnvironment = new Map<string, string[]>()
  private readonly unsubscribeResume: (() => void) | null

  constructor(options: AgentAwakeServiceOptions = {}) {
    this.blocker = options.blocker ?? powerSaveBlocker
    this.logger = options.logger ?? console
    this.now = options.now ?? Date.now
    this.statusLease = new AgentAwakeStatusLease(this.now, () => this.refresh('stale-expiry'))
    this.wslHostStatusLease = new AgentAwakeStatusLease(this.now, () =>
      this.refresh('stale-expiry')
    )
    // Preventing Windows lid sleep requires changing the user’s global power plan.
    this.linuxAssertion =
      options.linuxAssertion ??
      new LinuxLidSleepAssertion({
        logger: this.logger,
        now: this.now,
        onUnexpectedFailure: (reason) => this.refresh(reason)
      })
    this.macosAssertion =
      options.macosAssertion ??
      new MacosSystemSleepAssertion({
        logger: this.logger,
        now: this.now,
        onUnexpectedFailure: (reason) => this.refresh(reason)
      })
    this.platform = options.platform ?? process.platform
    const resumeSource = options.powerMonitor === undefined ? powerMonitor : options.powerMonitor
    if (resumeSource) {
      const onResume = () => this.refresh('power-resume')
      resumeSource.on('resume', onResume)
      this.unsubscribeResume = () => resumeSource.off('resume', onResume)
    } else {
      this.unsubscribeResume = null
    }
  }

  setEnabled(enabled: boolean): void {
    this.setMode(enabled ? 'auto' : 'off')
  }

  setMode(mode: ComputerAwakeMode): void {
    const normalized = normalizeComputerAwakeMode(mode)
    if (this.mode === normalized) {
      return
    }
    this.mode = normalized
    this.refresh('settings-change')
  }

  setBlockedByTeam(blocked: boolean): void {
    if (this.blockedByTeam === blocked) {
      return
    }
    this.blockedByTeam = blocked
    this.refresh('team-policy-change')
  }

  setStatuses(statuses: AgentAwakeStatus[]): void {
    this.statusLease.replace(statuses)
    this.refresh('status-change')
  }

  updateStatus(paneKey: string, status?: AgentAwakeStatus): void {
    this.statusLease.remove(paneKey)
    if (status) {
      this.statusLease.renew(status)
    }
    this.refresh('status-change')
  }

  /** Replace one WSL host's working agents; an empty list clears that host. */
  setWslHostStatuses(environmentId: string, statuses: readonly WslHostAwakeStatus[]): void {
    for (const key of this.wslHostKeysByEnvironment.get(environmentId) ?? []) {
      this.wslHostStatusLease.remove(key)
    }
    const keys: string[] = []
    const now = this.now()
    for (const status of statuses) {
      const key = `${environmentId}\0${status.paneKey}`
      keys.push(key)
      this.wslHostStatusLease.renew({
        paneKey: key,
        state: 'working',
        // Why clamp: a future stamp would overflow the expiry timer and re-arm it every millisecond.
        receivedAt: Math.min(status.receivedAt, now),
        observedInCurrentRuntime: true,
        ...(status.monitoring ? { monitoring: true } : {})
      })
    }
    if (keys.length > 0) {
      this.wslHostKeysByEnvironment.set(environmentId, keys)
    } else {
      this.wslHostKeysByEnvironment.delete(environmentId)
    }
    this.refresh('wsl-host-status-change')
  }

  /** Renew one accepted observation without rescanning every active agent. */
  observeStatusFreshness(status: AgentAwakeStatus): void {
    if (!this.statusLease.renew(status)) {
      return
    }
    if (this.effectiveMode() === 'auto' && !this.blockRequested) {
      this.applyAwakeDecision('status-freshness', 1)
    }
  }

  getStatus(): ComputerAwakeStatus {
    // Why: active means a sleep blocker is held, which only the last decision knows.
    return { mode: this.effectiveMode(), active: this.lastPublishedStatus?.active ?? false }
  }

  /** Local agents this runtime has seen working recently, independent of the awake setting.
   *  WSL-host agents are left out: they run git inside their distro, not on this machine's repos. */
  getWorkingAgentCount(): number {
    return this.statusLease.countEligible()
  }

  /** Recently active, non-monitoring local/WSL agents for repo maintenance (silent panes age out after 60m). */
  getMaintenanceActiveWorktreeIds(): readonly (string | undefined)[] {
    return [
      ...this.statusLease.listActiveMaintenanceWorktreeIds(),
      ...this.wslHostStatusLease.listActiveMaintenanceWorktreeIds()
    ]
  }

  /** Count of recently active, non-monitoring local/WSL agents for repo maintenance. */
  getMaintenanceWorkingAgentCount(): number {
    return this.getMaintenanceActiveWorktreeIds().length
  }

  subscribe(listener: (status: ComputerAwakeStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  dispose(): void {
    this.statusLease.dispose()
    this.wslHostStatusLease.dispose()
    this.unsubscribeResume?.()
    this.stopBlocker('dispose')
    this.macosAssertion.dispose()
    this.linuxAssertion.dispose()
  }

  private effectiveMode(): ComputerAwakeMode {
    return this.blockedByTeam ? 'off' : this.mode
  }

  private refresh(reason: string): void {
    const runningStatusCount = this.getEligibleRunningStatusCount()
    this.applyAwakeDecision(reason, runningStatusCount)
  }

  private applyAwakeDecision(reason: string, runningStatusCount: number): void {
    const mode = this.effectiveMode()
    const shouldBlock = mode === 'on' || (mode === 'auto' && runningStatusCount > 0)
    this.blockRequested = shouldBlock
    let held = false
    if (shouldBlock) {
      // First: a failing Linux assertion re-enters refresh, and this call's result must publish last.
      this.runAssertion(this.linuxAssertion, 'start', 'Linux lid', reason)
      const macosAssertionActive = this.runAssertion(
        this.macosAssertion,
        'start',
        'macOS system',
        reason
      )
      if (this.platform !== 'darwin' || !macosAssertionActive) {
        held = this.startBlocker(reason, runningStatusCount)
      } else {
        this.stopBlocker('macos-assertion-active', runningStatusCount)
        held = true
      }
    } else {
      this.stopBlocker(reason, runningStatusCount)
      this.runAssertion(this.macosAssertion, 'stop', 'macOS system', reason)
      this.runAssertion(this.linuxAssertion, 'stop', 'Linux lid', reason)
    }
    this.publishStatus(held)
  }

  private publishStatus(active: boolean): void {
    const status = { mode: this.effectiveMode(), active }
    if (
      this.lastPublishedStatus?.mode === status.mode &&
      this.lastPublishedStatus.active === status.active
    ) {
      return
    }
    this.lastPublishedStatus = status
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }

  private getEligibleRunningStatusCount(): number {
    return this.statusLease.countEligible() + this.wslHostStatusLease.countEligible()
  }

  private startBlocker(reason: string, runningStatusCount: number): boolean {
    const active = this.blockerIds.length > 0 && this.reconcileBlocker('start-reconcile')
    // A failed stop can leave a partial hold to retry without duplicating it.
    if (active || this.blockerIds.length > 0) {
      return active
    }
    try {
      // Keep the app request for disconnected RDP (#63214) and the display request for Modern Standby (#68750).
      if (this.platform === 'win32') {
        this.blockerIds.push(this.blocker.start('prevent-app-suspension'))
      }
      this.blockerIds.push(this.blocker.start('prevent-display-sleep'))
      return this.reconcileBlocker('post-start')
    } catch (err) {
      this.stopBlocker(reason, runningStatusCount)
      this.logger.warn('[agent-awake] failed to start blocker', {
        reason,
        mode: this.mode,
        runningStatusCount,
        error: err
      })
      return false
    }
  }

  private runAssertion(
    assertion: PlatformAwakeAssertion,
    action: 'start' | 'stop',
    label: string,
    reason: string
  ): boolean {
    try {
      return assertion[action](reason) !== false
    } catch (err) {
      this.logger.warn(`[agent-awake] failed to ${action} ${label} sleep assertion`, {
        reason,
        mode: this.mode,
        error: err
      })
      return false
    }
  }

  private stopBlocker(reason: string, runningStatusCount = 0): void {
    for (const id of this.blockerIds.splice(0)) {
      this.stopBlockerId(id, reason, runningStatusCount)
    }
  }

  private stopBlockerId(id: number, reason: string, runningStatusCount: number): void {
    try {
      this.blocker.stop(id)
    } catch (err) {
      this.blockerIds.push(id)
      this.logger.warn('[agent-awake] failed to stop blocker', {
        reason,
        mode: this.mode,
        runningStatusCount,
        blockerId: id,
        error: err
      })
    }
  }

  private reconcileBlocker(reason: string): boolean {
    const states = this.blockerIds.map((id) => this.isBlockerStarted(id, reason))
    if (states.length === (this.platform === 'win32' ? 2 : 1) && states.every(Boolean)) {
      return true
    }
    this.blockerIds = this.blockerIds.filter((_, index) => states[index] !== false)
    this.stopBlocker(reason)
    return false
  }

  private isBlockerStarted(id: number, reason: string): boolean | undefined {
    try {
      return this.blocker.isStarted(id)
    } catch (err) {
      this.logger.warn('[agent-awake] failed to reconcile blocker', {
        reason,
        blockerId: id,
        error: err
      })
      return undefined
    }
  }
}
