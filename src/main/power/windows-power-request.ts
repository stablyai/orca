import { powerMonitor } from 'electron'
import { createRequire } from 'node:module'
import type * as WindowsPower from '@orca/windows-power'
import { holdPowerSaveBlocker } from './power-save-blocker-hold'
import { onSystemResume } from './system-power-lifecycle'

const requireFromMain = createRequire(__filename)

type WindowsPowerAddon = typeof WindowsPower
type Logger = Pick<Console, 'warn'>

type WindowsAwakeHoldOptions = {
  logger?: Logger
  keepScreenOn?: boolean
  loadAddon?: () => WindowsPowerAddon
}

let addonUnavailable = false
let traditionalSleep = false
let lastAcquireFailure: string | null = null

/**
 * Holds this Windows computer awake until the returned release runs; null when it could not.
 * Electron's powerSaveBlocker keeps one request per app and neither type is a system request on Windows 11 (#63214, #68750).
 */
export function holdWindowsAwake(
  reason: string,
  options: WindowsAwakeHoldOptions = {}
): (() => void) | null {
  const logger = options.logger ?? console
  const native = probeWindowsPower(logger, options.loadAddon)
  if (!native) {
    return null
  }
  try {
    // System survives a dark, locked or disconnected screen; execution keeps Orca running in standby.
    let types = native.POWER_REQUEST_SYSTEM | native.POWER_REQUEST_EXECUTION
    // Modern Standby starts at display-off and on battery ends the other requests 5 min past the sleep timeout; unknown hardware counts as Modern Standby.
    if (options.keepScreenOn || !traditionalSleep) {
      types |= native.POWER_REQUEST_DISPLAY
    }
    const request = native.acquirePowerRequest(reason, types)
    lastAcquireFailure = null
    return () => native.releasePowerRequest(request)
  } catch (error) {
    const failure = String(error)
    if (failure !== lastAcquireFailure) {
      lastAcquireFailure = failure
      logger.warn('[agent-awake] failed to hold a Windows power request', { error })
    }
    return null
  }
}

/** Loads the addon and reads the machine's sleep model; null when the addon is missing. */
function probeWindowsPower(
  logger: Logger,
  loadAddon: () => WindowsPowerAddon = loadWindowsPowerAddon
): WindowsPowerAddon | null {
  if (addonUnavailable) {
    return null
  }
  try {
    const native = loadAddon()
    // First native call: it loads the binary, so a throw here means the addon is missing.
    traditionalSleep = native.isModernStandbyCapable() === false
    return native
  } catch (error) {
    addonUnavailable = true
    logger.warn('[agent-awake] Windows power requests are unavailable', { error })
    return null
  }
}

/** Whether staying awake holds the screen on here anyway: Modern Standby, or hardware Orca can't read. */
export function windowsNeedsScreenOn(): boolean {
  probeWindowsPower(console)
  return !traditionalSleep
}

function loadWindowsPowerAddon(): WindowsPowerAddon {
  return requireFromMain('@orca/windows-power')
}

/** Electron's blocker when no native request is held. App suspension is a system request only on Windows S3, known once the addon has run. */
export function windowsFallbackBlockerType(): 'prevent-app-suspension' | 'prevent-display-sleep' {
  return traditionalSleep ? 'prevent-app-suspension' : 'prevent-display-sleep'
}

/** holdWindowsAwake, taken again whenever Windows may have ended it: on sleep entry, and on battery after the sleep timeout. */
export function holdWindowsAwakeRenewed(
  reason: string,
  options: { logger?: Logger; keepScreenOn?: boolean; onLost?: () => void } = {}
): (() => void) | null {
  let release = holdWindowsAwake(reason, options)
  if (!release) {
    return null
  }
  let stopped = false
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    offResume()
    offAcPower()
    release?.()
    release = null
  }
  const renew = (): void => {
    // An earlier listener of the same event can stop this hold first.
    if (stopped) {
      return
    }
    release?.()
    release = holdWindowsAwake(reason, options)
    if (!release) {
      stop()
      options.onLost?.()
    }
  }
  const offResume = onSystemResume(renew)
  const offAcPower = onAcPower(renew)
  return stop
}

/** The renewed hold for work with no service behind it: Electron's blocker stands in whenever Windows refuses the request. */
export function holdWindowsAwakeWithFallback(reason: string): () => void {
  let releaseFallback: (() => void) | null = null
  const holdFallback = (): void => {
    releaseFallback = holdPowerSaveBlocker(windowsFallbackBlockerType())
  }
  const releaseNative = holdWindowsAwakeRenewed(reason, { onLost: holdFallback })
  if (!releaseNative) {
    holdFallback()
  }
  return () => {
    releaseNative?.()
    releaseFallback?.()
  }
}

const acPowerListeners = new Set<() => void>()
const notifyAcPower = (): void => {
  for (const listener of Array.from(acPowerListeners)) {
    try {
      listener()
    } catch (error) {
      console.warn('[agent-awake] Windows power request renewal failed', error)
    }
  }
}

// One powerMonitor listener however many holds are live, so bot runs can't trip its listener limit.
function onAcPower(listener: () => void): () => void {
  if (acPowerListeners.size === 0) {
    powerMonitor.on('on-ac', notifyAcPower)
  }
  acPowerListeners.add(listener)
  return () => {
    if (acPowerListeners.delete(listener) && acPowerListeners.size === 0) {
      powerMonitor.off('on-ac', notifyAcPower)
    }
  }
}

const RETRY_MS = 30_000
// Consecutive refusals double the retry delay up to this many base delays.
const MAX_RETRY_BACKOFF_FACTOR = 16

type WindowsPowerRequestAssertionOptions = {
  logger?: Logger
  onUnexpectedFailure?: (reason: string) => void
}

/** Keep computer awake's own request; start() reports whether Windows granted it. */
export class WindowsPowerRequestAssertion {
  private release: (() => void) | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private refusals = 0
  private keepScreenOn = false

  constructor(private readonly options: WindowsPowerRequestAssertionOptions = {}) {}

  start(reason: string, keepScreenOn = false): boolean {
    if (process.platform !== 'win32') {
      return false
    }
    if (this.keepScreenOn !== keepScreenOn) {
      this.stop(reason)
      this.keepScreenOn = keepScreenOn
    }
    // A pending retry means Windows just refused; agent status changes must not hammer it.
    if (this.release || this.retryTimer) {
      return this.release !== null
    }
    this.release = holdWindowsAwakeRenewed('Orca is keeping this computer awake', {
      logger: this.options.logger,
      keepScreenOn,
      onLost: () => {
        this.release = null
        this.scheduleRetry()
        this.options.onUnexpectedFailure?.('windows-power-request-lost')
      }
    })
    if (this.release) {
      this.refusals = 0
    } else {
      this.scheduleRetry()
    }
    return this.release !== null
  }

  stop(_reason: string): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.refusals = 0
    const release = this.release
    this.release = null
    release?.()
  }

  dispose(): void {
    this.stop('dispose')
  }

  // Without this, On mode with no agent activity would stay on Electron's weaker blocker.
  private scheduleRetry(): void {
    if (addonUnavailable) {
      return
    }
    const delay = RETRY_MS * Math.min(2 ** this.refusals, MAX_RETRY_BACKOFF_FACTOR)
    this.refusals += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.options.onUnexpectedFailure?.('windows-power-request-retry')
    }, delay)
    this.retryTimer.unref?.()
  }
}
