import { powerMonitor } from 'electron'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeMode,
  type ComputerAwakeReason,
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
  private keepAwakeWhileTerminalProcessesRun = false
  private activeTerminalProcessCount = 0
  // Why separate from published active: a failing blocker must not be retried on every hook heartbeat.
  private blockRequested = false
  private readonly statusListeners = new Set<(status: ComputerAwakeStatus) => void>()
  private readonly terminalProcessPolicyListeners = new Set<(enabled: boolean) => void>()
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

  /** Keeps this computer awake while active processes run in registered local terminals. */
  setKeepAwakeWhileTerminalProcessesRun(keepAwakeWhileTerminalProcessesRun: boolean): void {
    this.applySettings({ keepAwakeWhileTerminalProcessesRun })
  }

  /** Applies committed mode, screen, and terminal-process preferences together in one refresh. */
  applySettings(settings: {
    mode?: ComputerAwakeMode
    keepScreenOn?: boolean
    keepAwakeWhileTerminalProcessesRun?: boolean
  }): void {
    const wasTerminalEnabled = this.isTerminalProcessAwakeEnabled()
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
    if (
      settings.keepAwakeWhileTerminalProcessesRun !== undefined &&
      this.keepAwakeWhileTerminalProcessesRun !== settings.keepAwakeWhileTerminalProcessesRun
    ) {
      this.keepAwakeWhileTerminalProcessesRun = settings.keepAwakeWhileTerminalProcessesRun
      changed = true
    }
    if (changed) {
      this.notifyTerminalProcessPolicyIfChanged(wasTerminalEnabled)
      this.refresh('settings-change')
    }
  }

  isTerminalProcessAwakeEnabled(): boolean {
    return !this.blockedByTeam && this.keepAwakeWhileTerminalProcessesRun
  }

  subscribeTerminalProcessAwakeEnabled(listener: (enabled: boolean) => void): () => void {
    this.terminalProcessPolicyListeners.add(listener)
    return () => this.terminalProcessPolicyListeners.delete(listener)
  }

  setActiveTerminalProcessCount(count: number): void {
    const normalized = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
    if (this.activeTerminalProcessCount === normalized) {
      return
    }
    this.activeTerminalProcessCount = normalized
    this.refresh('terminal-process-change')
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
    const wasTerminalEnabled = this.isTerminalProcessAwakeEnabled()
    this.blockedByTeam = blocked
    this.notifyTerminalProcessPolicyIfChanged(wasTerminalEnabled)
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
    if (this.effectiveMode() !== 'auto') {
      return
    }
    if (!this.blockRequested) {
      this.applyAwakeDecision('status-freshness', 1)
    } else if (
      this.lastPublishedStatus?.active === true &&
      !this.lastPublishedStatus.reasons?.includes('agent')
    ) {
      this.publishStatus(true, this.computeActiveReasons('auto', 1))
    }
  }

  getStatus(): ComputerAwakeStatus {
    // Why: active means a sleep blocker is held, which only the last decision knows.
    return {
      mode: this.effectiveMode(),
      active: this.lastPublishedStatus?.active ?? false,
      reasons: this.lastPublishedStatus?.reasons ?? []
    }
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
    this.activeTerminalProcessCount = 0
    this.terminalProcessPolicyListeners.clear()
    this.unsubscribeResume?.()
    this.blocker.stop({ reason: 'dispose', mode: this.mode })
    this.windowsAssertion.dispose()
    this.macosAssertion.dispose()
    this.linuxAssertion.dispose()
  }

  private notifyTerminalProcessPolicyIfChanged(wasEnabled: boolean): void {
    const enabled = this.isTerminalProcessAwakeEnabled()
    if (enabled === wasEnabled) {
      return
    }
    for (const listener of this.terminalProcessPolicyListeners) {
      listener(enabled)
    }
  }

  private effectiveMode(): ComputerAwakeMode {
    return this.blockedByTeam ? 'off' : this.mode
  }

  private refresh(reason: string): void {
    const runningStatusCount = this.getEligibleRunningStatusCount()
    this.applyAwakeDecision(reason, runningStatusCount)
  }

  private computeActiveReasons(
    mode: ComputerAwakeMode,
    runningStatusCount: number
  ): ComputerAwakeReason[] {
    if (mode === 'on') {
      return ['manual']
    }
    const reasons: ComputerAwakeReason[] = []
    if (mode === 'auto' && runningStatusCount > 0) {
      reasons.push('agent')
    }
    if (this.isTerminalProcessAwakeEnabled() && this.activeTerminalProcessCount > 0) {
      reasons.push('terminal')
    }
    return reasons
  }

  private applyAwakeDecision(reason: string, runningStatusCount: number): void {
    const mode = this.effectiveMode()
    const activeReasons = this.computeActiveReasons(mode, runningStatusCount)
    const shouldBlock = activeReasons.length > 0
    this.blockRequested = shouldBlock
    const blockerDetails = {
      reason,
      mode: this.mode,
      runningStatusCount,
      activeTerminalProcessCount: this.activeTerminalProcessCount
    }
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
    this.publishStatus(held, held ? activeReasons : [])
  }

  private publishStatus(active: boolean, reasons: readonly ComputerAwakeReason[]): void {
    const status: ComputerAwakeStatus = { mode: this.effectiveMode(), active, reasons }
    const prev = this.lastPublishedStatus
    if (
      prev?.mode === status.mode &&
      prev.active === status.active &&
      sameReasons(prev.reasons ?? [], reasons)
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

function sameReasons(
  left: readonly ComputerAwakeReason[],
  right: readonly ComputerAwakeReason[]
): boolean {
  return left.length === right.length && left.every((reason, index) => reason === right[index])
}
