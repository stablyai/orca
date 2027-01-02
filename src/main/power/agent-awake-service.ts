import { powerMonitor } from 'electron'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeMode,
  type ComputerAwakeStatus
} from '#shared/app-lifecycle/computer-awake-mode'
import {
  ElectronAwakeBlocker,
  type AwakeBlockerType,
  type PowerSaveBlocker
} from './electron-awake-blocker'
import { LinuxLidSleepAssertion } from './linux-lid-sleep-assertion'
import { isOwnSleepLockObeyed } from './linux-sleep-lock-support'
import { MacosSystemSleepAssertion } from './macos-system-sleep-assertion'
import {
  WindowsPowerRequestAssertion,
  windowsFallbackBlockerType,
  windowsNeedsScreenOn
} from './windows-power-request'
import { AgentAwakeStatusLease, type AgentAwakeStatus } from './agent-awake-status-lease'

/** A pane working on a WSL host, stamped with this machine's receipt time, never the host's clock. */
export type WslHostAwakeStatus = { paneKey: string; receivedAt: number; monitoring?: boolean }

type PlatformAwakeAssertion = {
  start: (reason: string, keepScreenOn: boolean) => boolean | void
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
  private keepScreenOn = false
  // Why separate from published active: a failing blocker must not be retried on every hook heartbeat.
  private blockRequested = false
  private readonly statusListeners = new Set<(status: ComputerAwakeStatus) => void>()
  private lastPublishedStatus: ComputerAwakeStatus | null = null
  private readonly blocker: ElectronAwakeBlocker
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
  private readonly unsubscribeResume: (() => void) | null

  constructor(options: AgentAwakeServiceOptions = {}) {
    this.logger = options.logger ?? console
    this.blocker = new ElectronAwakeBlocker(this.logger, options.blocker)
    this.now = options.now ?? Date.now
    this.platform = options.platform ?? process.platform
    this.statusLease = new AgentAwakeStatusLease(this.now, () => this.refresh('stale-expiry'))
    this.wslHostStatusLease = new AgentAwakeStatusLease(this.now, () =>
      this.refresh('stale-expiry')
    )
    const refresh = (reason: string): void => this.refresh(reason)
    // Preventing Windows lid sleep requires changing the user’s global power plan.
    this.linuxAssertion =
      options.linuxAssertion ??
      new LinuxLidSleepAssertion({
        logger: this.logger,
        now: this.now,
        onLockObeyed: refresh,
        platform: this.platform,
        onUnexpectedFailure: refresh
      })
    this.macosAssertion =
      options.macosAssertion ??
      new MacosSystemSleepAssertion({
        logger: this.logger,
        now: this.now,
        platform: this.platform,
        onUnexpectedFailure: refresh
      })
    this.windowsAssertion =
      options.windowsAssertion ??
      new WindowsPowerRequestAssertion({
        logger: this.logger,
        platform: this.platform,
        onUnexpectedFailure: refresh
      })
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
    this.applySettings({ mode })
  }

  /** Holds the display too while awake; off lets the screen turn off and lock. */
  setKeepScreenOn(keepScreenOn: boolean): void {
    this.applySettings({ keepScreenOn })
  }

  /** Applies committed mode and screen preference together in one refresh. */
  applySettings(settings: { mode?: ComputerAwakeMode; keepScreenOn?: boolean }): void {
    let changed = false
    if (settings.mode !== undefined) {
      const normalized = normalizeComputerAwakeMode(settings.mode)
      if (this.mode !== normalized) {
        this.mode = normalized
        changed = true
      }
    }
    if (settings.keepScreenOn !== undefined && this.keepScreenOn !== settings.keepScreenOn) {
      this.keepScreenOn = settings.keepScreenOn
      changed = true
    }
    if (changed) {
      this.refresh('settings-change')
    }
  }

  /** True where keeping this machine awake holds the screen on whatever the setting says. */
  async needsScreenOn(): Promise<boolean> {
    if (this.platform === 'linux') {
      return !(await isOwnSleepLockObeyed())
    }
    return this.platform === 'win32' && windowsNeedsScreenOn()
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

  clearWslHostStatuses(): void {
    this.wslHostKeysByEnvironment.clear()
    this.wslHostStatusLease.replace([])
    this.refresh('wsl-host-status-change')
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
    this.blocker.stop({ reason: 'dispose', mode: this.mode })
    this.windowsAssertion.dispose()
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
    const blockerDetails = { reason, mode: this.mode, runningStatusCount }
    let held = false
    if (shouldBlock) {
      // First: a failing Linux assertion re-enters refresh, and this call's result must publish last.
      const linuxHeld = this.runAssertion(this.linuxAssertion, 'start', 'Linux lid', reason)
      const macosHeld = this.runAssertion(this.macosAssertion, 'start', 'macOS system', reason)
      const windowsHeld = this.runAssertion(this.windowsAssertion, 'start', 'Windows power', reason)
      if (
        (this.platform === 'darwin' && macosHeld) ||
        (this.platform === 'linux' && linuxHeld) ||
        (this.platform === 'win32' && windowsHeld)
      ) {
        this.blocker.stop({ ...blockerDetails, reason: 'native-assertion-active' })
        held = true
      } else {
        held = this.blocker.start(this.blockerType(), blockerDetails)
      }
    } else {
      this.blocker.stop(blockerDetails)
      this.runAssertion(this.windowsAssertion, 'stop', 'Windows power', reason)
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

  /** Electron's share when no native hold is enough alone. */
  private blockerType(): AwakeBlockerType {
    if (this.platform === 'win32') {
      // Electron holds one type, so here staying awake outranks keepScreenOn.
      return windowsFallbackBlockerType()
    }
    // Linux gets here only to hold the display; app suspension holds nothing on desktops without that service.
    return this.platform === 'darwin' && !this.keepScreenOn
      ? 'prevent-app-suspension'
      : 'prevent-display-sleep'
  }

  private runAssertion(
    assertion: PlatformAwakeAssertion,
    action: 'start' | 'stop',
    label: string,
    reason: string
  ): boolean {
    try {
      return assertion[action](reason, this.keepScreenOn) !== false
    } catch (err) {
      this.logger.warn(`[agent-awake] failed to ${action} ${label} sleep assertion`, {
        reason,
        mode: this.mode,
        error: err
      })
      return false
    }
  }
}
