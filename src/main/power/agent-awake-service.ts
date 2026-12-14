import { powerMonitor, powerSaveBlocker } from 'electron'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeMode,
  type ComputerAwakeStatus
} from '../../shared/app-lifecycle/computer-awake-mode'
import { LinuxLidSleepAssertion } from './linux-lid-sleep-assertion'
import { MacosSystemSleepAssertion } from './macos-system-sleep-assertion'
import { WindowsDisplaySleepAssertion } from './windows-display-sleep-assertion'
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
  windowsAssertion?: PlatformAwakeAssertion
}

export class AgentAwakeService {
  private mode: ComputerAwakeMode = 'off'
  private blockedByTeam = false
  private blockerId: number | null = null
  // Why separate from published active: a failing blocker must not be retried on every hook heartbeat.
  private blockRequested = false
  private readonly statusListeners = new Set<(status: ComputerAwakeStatus) => void>()
  private lastPublishedStatus: ComputerAwakeStatus | null = null
  private readonly blocker: PowerSaveBlocker
  private readonly linuxAssertion: PlatformAwakeAssertion
  private readonly logger: Logger
  private readonly macosAssertion: PlatformAwakeAssertion
  private readonly windowsAssertion: PlatformAwakeAssertion
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  private readonly statusLease: AgentAwakeStatusLease
  // Why separate: WSL-host agents report through their host's session stream, not the local hook server.
  private readonly wslHostStatusLease: AgentAwakeStatusLease
  private readonly wslHostKeysByEnvironment = new Map<string, string[]>()
  private readonly unsubscribeResume?: () => void

  constructor(options: AgentAwakeServiceOptions = {}) {
    this.blocker = options.blocker ?? powerSaveBlocker
    this.logger = options.logger ?? console
    this.now = options.now ?? Date.now
    const onExpiry = () => this.refresh('stale-expiry')
    this.statusLease = new AgentAwakeStatusLease(this.now, onExpiry)
    this.wslHostStatusLease = new AgentAwakeStatusLease(this.now, onExpiry)
    const nativeOptions = {
      logger: this.logger,
      now: this.now,
      onUnexpectedFailure: (reason: string) => this.refresh(reason),
      shouldRetry: () => this.getStatus().active
    }
    this.linuxAssertion = options.linuxAssertion ?? new LinuxLidSleepAssertion(nativeOptions)
    this.macosAssertion = options.macosAssertion ?? new MacosSystemSleepAssertion(nativeOptions)
    this.windowsAssertion =
      options.windowsAssertion ?? new WindowsDisplaySleepAssertion(nativeOptions)
    this.platform = options.platform ?? process.platform
    const resumeSource = options.powerMonitor === undefined ? powerMonitor : options.powerMonitor
    if (resumeSource) {
      const onResume = () => this.refresh('power-resume')
      resumeSource.on('resume', onResume)
      this.unsubscribeResume = () => resumeSource.off('resume', onResume)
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
    } else {
      this.verifyWindowsBlocker()
    }
  }

  getStatus(): ComputerAwakeStatus {
    this.verifyWindowsBlocker()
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
    if (this.platform === 'win32') {
      this.lastPublishedStatus = null
      this.windowsAssertion.dispose()
    }
    this.macosAssertion.dispose()
    this.linuxAssertion.dispose()
  }

  private effectiveMode(): ComputerAwakeMode {
    return this.blockedByTeam ? 'off' : this.mode
  }

  private refresh(reason: string): void {
    const running = this.statusLease.countEligible() + this.wslHostStatusLease.countEligible()
    this.applyAwakeDecision(reason, running)
  }

  private applyAwakeDecision(reason: string, runningStatusCount: number): void {
    const mode = this.effectiveMode()
    const shouldBlock = mode === 'on' || (mode === 'auto' && runningStatusCount > 0)
    this.blockRequested = shouldBlock
    let held = false
    if (shouldBlock) {
      // First: a failing Linux assertion re-enters refresh, and this call's result must publish last.
      this.runAssertion(this.linuxAssertion, 'start', 'Linux lid', reason)
      const macosHeld = this.runAssertion(this.macosAssertion, 'start', 'macOS system', reason)
      if (this.platform !== 'darwin' || !macosHeld) {
        held = this.startBlocker(reason, runningStatusCount)
        if (this.platform === 'win32' && held && !this.lastPublishedStatus?.active) {
          this.runAssertion(this.windowsAssertion, 'start', 'Windows display', reason)
        }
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
    const previous = this.lastPublishedStatus
    if (previous?.mode === status.mode && previous.active === active) {
      return
    }
    this.lastPublishedStatus = status
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }

  private startBlocker(reason: string, runningStatusCount: number): boolean {
    if (this.blockerId !== null) {
      const active = this.reconcileBlocker('start-reconcile')
      if (active || this.platform === 'win32' || this.blockerId !== null) {
        return active
      }
    }
    try {
      // An Electron display lock would displace the Windows system request needed after RDP disconnects.
      const blockerType =
        this.platform === 'win32' ? 'prevent-app-suspension' : 'prevent-display-sleep'
      this.blockerId = this.blocker.start(blockerType)
      return this.reconcileBlocker('post-start')
    } catch (err) {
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
    if (this.platform === 'win32' && this.lastPublishedStatus?.active) {
      this.runAssertion(this.windowsAssertion, 'stop', 'Windows display', reason)
    }
    if (this.blockerId === null) {
      return
    }
    const id = this.blockerId
    try {
      this.blocker.stop(id)
      this.blockerId = null
    } catch (err) {
      this.logger.warn('[agent-awake] failed to stop blocker', {
        reason,
        mode: this.mode,
        runningStatusCount,
        blockerId: id,
        error: err
      })
    }
  }

  private verifyWindowsBlocker(): void {
    const active = this.lastPublishedStatus?.active
    if (this.platform === 'win32' && active && !this.reconcileBlocker('status-check')) {
      this.publishStatus(false)
    }
  }

  private reconcileBlocker(reason: string): boolean {
    const blockerId = this.blockerId
    if (blockerId === null) {
      return false
    }
    try {
      if (this.blocker.isStarted(blockerId) === true) {
        return true
      }
      this.blockerId = null
    } catch (error) {
      this.logger.warn('[agent-awake] failed to reconcile blocker', { reason, blockerId, error })
    }
    this.stopBlocker(reason)
    return false
  }
}
