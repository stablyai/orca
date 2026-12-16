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
  loadAddon?: () => WindowsPowerAddon
  omitDisplay?: boolean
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
  if (addonUnavailable) {
    return null
  }
  const logger = options.logger ?? console
  let native: WindowsPowerAddon
  try {
    native = (options.loadAddon ?? loadWindowsPowerAddon)()
    if (!options.omitDisplay) {
      // First native call loads the binary. Keep the detected hardware for the Electron fallback.
      traditionalSleep = native.isModernStandbyCapable() === false
    }
  } catch (error) {
    addonUnavailable = true
    logger.warn('[agent-awake] Windows power requests are unavailable', { error })
    return null
  }
  try {
    // System survives a dark, locked or disconnected screen; execution keeps Orca running in standby.
    let types = native.POWER_REQUEST_SYSTEM | native.POWER_REQUEST_EXECUTION
    // Modern Standby starts at display-off and on battery ends the other requests 5 min past the sleep timeout; unknown hardware counts as Modern Standby.
    if (!traditionalSleep && !options.omitDisplay) {
      types |= native.POWER_REQUEST_DISPLAY
    }
    const request = native.acquirePowerRequest(reason, types)
    if (!options.omitDisplay) {
      lastAcquireFailure = null
    }
    return () => native.releasePowerRequest(request)
  } catch (error) {
    const failure = String(error)
    if (!options.omitDisplay && failure !== lastAcquireFailure) {
      lastAcquireFailure = failure
      logger.warn('[agent-awake] failed to hold a Windows power request', { error })
    }
    return null
  }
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
  options: { logger?: Logger; onLost?: () => void; omitDisplay?: boolean } = {}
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

// A non-interactive session can deny DISPLAY but still honor SYSTEM and EXECUTION.
function holdWithoutDisplay(reason: string, onLost?: () => void): (() => void) | null {
  return traditionalSleep || addonUnavailable
    ? null
    : holdWindowsAwakeRenewed(reason, { omitDisplay: true, onLost })
}

/** The renewed hold for work with no service behind it: Electron's blocker stands in whenever Windows refuses the request. */
export function holdWindowsAwakeWithFallback(reason: string): () => void {
  let releaseFallback: (() => void) | null = null
  const holdFallback = (): void => {
    const stopBlocker = holdPowerSaveBlocker(windowsFallbackBlockerType())
    const releaseSystem = holdWithoutDisplay(reason)
    releaseFallback = () => {
      releaseSystem?.()
      stopBlocker()
    }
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

const KEEP_AWAKE_REASON = 'Orca is keeping this computer awake'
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
  private releaseSystem: (() => void) | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private refusals = 0

  constructor(private readonly options: WindowsPowerRequestAssertionOptions = {}) {}

  start(_reason: string): boolean {
    if (process.platform !== 'win32') {
      return false
    }
    // A pending retry means Windows just refused; agent status changes must not hammer it.
    if (this.release || this.retryTimer) {
      return this.release !== null
    }
    this.release = holdWindowsAwakeRenewed(KEEP_AWAKE_REASON, {
      logger: this.options.logger,
      onLost: () => {
        this.release = null
        this.scheduleRetry()
        this.options.onUnexpectedFailure?.('windows-power-request-lost')
      }
    })
    if (this.release) {
      this.releaseSystem?.()
      this.releaseSystem = null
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
    this.releaseSystem?.()
    this.releaseSystem = null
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
    // Keep Electron’s display fallback and retry the full request on the original schedule.
    this.releaseSystem ??= holdWithoutDisplay(KEEP_AWAKE_REASON, () => {
      this.releaseSystem = null
    })
    const delay = RETRY_MS * Math.min(2 ** this.refusals, MAX_RETRY_BACKOFF_FACTOR)
    this.refusals += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.options.onUnexpectedFailure?.('windows-power-request-retry')
    }, delay)
    this.retryTimer.unref?.()
  }
}
