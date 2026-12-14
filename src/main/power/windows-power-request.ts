import { powerMonitor } from 'electron'
import { createRequire } from 'node:module'
import type * as WindowsPower from '@orca/windows-power'

const requireFromMain = createRequire(__filename)

type WindowsPowerAddon = typeof WindowsPower
type Logger = Pick<Console, 'warn'>

type WindowsAwakeHoldOptions = {
  logger?: Logger
  loadAddon?: () => WindowsPowerAddon
}

let addonUnavailable = false
// A refused request is retried at most this often, not on every agent status change.
const ACQUIRE_RETRY_MS = 30_000
let acquireRetryAt = 0
let lastAcquireFailure: string | null = null

/**
 * Holds this Windows computer awake until the returned release runs; null when it could not.
 * Electron's powerSaveBlocker keeps one request per app and neither type is a system request on Windows 11 (#63214, #68750).
 */
export function holdWindowsAwake(
  reason: string,
  options: WindowsAwakeHoldOptions = {}
): (() => void) | null {
  if (addonUnavailable || Date.now() < acquireRetryAt) {
    return null
  }
  const logger = options.logger ?? console
  let native: WindowsPowerAddon
  let modernStandby: boolean | null
  try {
    native = (options.loadAddon ?? loadWindowsPowerAddon)()
    // First native call: it loads the binary, so a throw here means the addon is missing.
    modernStandby = native.isModernStandbyCapable()
  } catch (error) {
    addonUnavailable = true
    logger.warn('[agent-awake] Windows power requests are unavailable', { error })
    return null
  }
  try {
    // System survives a dark, locked or disconnected screen; execution keeps Orca running in standby.
    let types = native.POWER_REQUEST_SYSTEM | native.POWER_REQUEST_EXECUTION
    // Modern Standby starts at display-off and on battery ends the other requests 5 min past the sleep timeout; unknown hardware counts as Modern Standby.
    if (modernStandby !== false) {
      types |= native.POWER_REQUEST_DISPLAY
    }
    const request = native.acquirePowerRequest(reason, types)
    lastAcquireFailure = null
    return () => native.releasePowerRequest(request)
  } catch (error) {
    acquireRetryAt = Date.now() + ACQUIRE_RETRY_MS
    const failure = String(error)
    if (failure !== lastAcquireFailure) {
      lastAcquireFailure = failure
      logger.warn('[agent-awake] failed to hold a Windows power request', { error })
    }
    return null
  }
}

function loadWindowsPowerAddon(): WindowsPowerAddon {
  return requireFromMain('@orca/windows-power')
}

type WindowsPowerRequestAssertionOptions = {
  logger?: Logger
  onUnexpectedFailure?: (reason: string) => void
}

/** Keep computer awake's own request; start() reports whether Windows granted it. */
export class WindowsPowerRequestAssertion {
  private release: (() => void) | null = null
  private watching = false

  constructor(private readonly options: WindowsPowerRequestAssertionOptions = {}) {}

  start(_reason: string): boolean {
    if (process.platform !== 'win32') {
      return false
    }
    this.release ??= this.hold()
    if (this.release && !this.watching) {
      this.watching = true
      powerMonitor.on('resume', this.renew)
      powerMonitor.on('on-ac', this.renew)
    }
    return this.release !== null
  }

  stop(_reason: string): void {
    if (this.watching) {
      this.watching = false
      powerMonitor.off('resume', this.renew)
      powerMonitor.off('on-ac', this.renew)
    }
    const release = this.release
    this.release = null
    release?.()
  }

  dispose(): void {
    this.stop('dispose')
  }

  private hold(): (() => void) | null {
    return holdWindowsAwake('Orca is keeping this computer awake', { logger: this.options.logger })
  }

  // Windows terminates requests on sleep entry, and on battery after its sleep timeout; a new one is sure to be in force.
  private readonly renew = (): void => {
    this.release?.()
    this.release = this.hold()
    if (!this.release) {
      this.stop('renewal-failed')
      this.options.onUnexpectedFailure?.('windows-power-request-lost')
    }
  }
}
