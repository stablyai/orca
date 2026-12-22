import { powerMonitor } from 'electron'
import { createRequire } from 'node:module'
import type * as WindowsPower from '@orca/windows-power'
import { holdPowerSaveBlocker } from './power-save-blocker-hold'
import { onSystemResume } from './system-power-lifecycle'
import { brandName } from '../../shared/quibo/branding'

const requireFromMain = createRequire(__filename)

type WindowsPowerAddon = typeof WindowsPower
type Logger = Pick<Console, 'warn'>

type WindowsAwakeHoldOptions = {
  logger?: Logger
  keepScreenOn?: boolean
  loadAddon?: () => WindowsPowerAddon
  omitDisplay?: boolean
  onDisplayRefused?: () => void
}

let addonUnavailable = false
let traditionalSleep = false
let confirmedModernStandby = false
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
  const probed = probeWindowsPower(logger, options.loadAddon, options.omitDisplay === true)
  if (!probed) {
    return null
  }
  const { native, modernStandby } = probed
  const includeDisplay =
    !options.omitDisplay && (options.keepScreenOn === true || modernStandby !== false)
  try {
    // System survives a dark, locked or disconnected screen; execution keeps Orca running in standby.
    let types = native.POWER_REQUEST_SYSTEM | native.POWER_REQUEST_EXECUTION
    // Modern Standby starts at display-off and on battery ends the other requests 5 min past the sleep timeout; unknown hardware counts as Modern Standby.
    if (includeDisplay) {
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
    if (includeDisplay) {
      options.onDisplayRefused?.()
    }
    return null
  }
}

/** Loads the addon and reads the machine's sleep model; null when the addon is missing. */
function probeWindowsPower(
  logger: Logger,
  loadAddon: () => WindowsPowerAddon = loadWindowsPowerAddon,
  skipSleepModelCheck = false
): { native: WindowsPowerAddon; modernStandby: boolean | null } | null {
  if (addonUnavailable) {
    return null
  }
  try {
    const native = loadAddon()
    if (skipSleepModelCheck) {
      return { native, modernStandby: false }
    }
    // First native call: it loads the binary, so a throw here means the addon is missing.
    const modernStandby = native.isModernStandbyCapable()
    traditionalSleep = modernStandby === false
    confirmedModernStandby = modernStandby ?? confirmedModernStandby
    return { native, modernStandby }
  } catch (error) {
    addonUnavailable = true
    logger.warn('[agent-awake] Windows power requests are unavailable', { error })
    return null
  }
}

/** Whether staying awake holds the screen on here anyway: Modern Standby, or hardware Orca can't read. */
export function windowsNeedsScreenOn(): boolean {
  return probeWindowsPower(console) ? !traditionalSleep : confirmedModernStandby
}

function loadWindowsPowerAddon(): WindowsPowerAddon {
  return requireFromMain('@orca/windows-power')
}

/** Electron holds only one request type, so only confirmed Modern Standby falls back to display sleep; unknown or missing-addon hosts keep app suspension for disconnected RDP (#63214). */
export function windowsFallbackBlockerType(): 'prevent-app-suspension' | 'prevent-display-sleep' {
  return confirmedModernStandby ? 'prevent-display-sleep' : 'prevent-app-suspension'
}

/** holdWindowsAwake, taken again whenever Windows may have ended it: on sleep entry, and on battery after the sleep timeout. */
export function holdWindowsAwakeRenewed(
  reason: string,
  options: WindowsAwakeHoldOptions & { onLost?: () => void } = {}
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

const KEEP_AWAKE_REASON = brandName('Orca is keeping this computer awake')
const RETRY_MS = 30_000
// Consecutive refusals double the retry delay up to this many base delays.
const MAX_RETRY_BACKOFF_FACTOR = 16

type WindowsPowerRequestAssertionOptions = {
  logger?: Logger
  onUnexpectedFailure?: (reason: string) => void
  platform?: NodeJS.Platform
}

/** Keep computer awake's own request; start() reports whether Windows granted it. */
export class WindowsPowerRequestAssertion {
  private release: (() => void) | null = null
  private releaseSystem: (() => void) | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private refusals = 0
  private keepScreenOn = false

  constructor(private readonly options: WindowsPowerRequestAssertionOptions = {}) {}

  start(_reason: string, keepScreenOn = false): boolean {
    if ((this.options.platform ?? process.platform) !== 'win32') {
      return false
    }
    const changed = this.keepScreenOn !== keepScreenOn
    if (changed) {
      this.keepScreenOn = keepScreenOn
      if (this.retryTimer) {
        clearTimeout(this.retryTimer)
        this.retryTimer = null
      }
      this.refusals = 0
    } else if (this.release || this.retryTimer) {
      // A pending retry means Windows just refused; agent status changes must not hammer it.
      return this.release !== null
    }
    const previous = this.release
    const keepSystem = changed && previous !== null && keepScreenOn && traditionalSleep
    let next: (() => void) | null = null
    next = holdWindowsAwakeRenewed(KEEP_AWAKE_REASON, {
      logger: this.options.logger,
      keepScreenOn,
      onDisplayRefused: () => {
        if (this.releaseSystem === next) {
          this.releaseSystem = null
        }
        this.keepSystemAwake()
      },
      onLost: () => {
        if (this.release === next) {
          this.release = null
          this.scheduleRetry()
          this.options.onUnexpectedFailure?.('windows-power-request-lost')
        } else if (this.releaseSystem === next) {
          this.releaseSystem = null
        }
      }
    })
    this.release = next
    if (next) {
      previous?.()
      this.releaseSystem?.()
      this.releaseSystem = null
      this.refusals = 0
      return true
    }
    if (keepSystem && !this.releaseSystem) {
      this.releaseSystem = previous
    } else {
      previous?.()
    }
    this.scheduleRetry()
    return false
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

  // A non-interactive session can deny DISPLAY but still honor SYSTEM and EXECUTION.
  private keepSystemAwake(): void {
    this.releaseSystem ??= holdWindowsAwakeRenewed(KEEP_AWAKE_REASON, {
      logger: this.options.logger,
      omitDisplay: true,
      onLost: () => {
        this.releaseSystem = null
      }
    })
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
