import { spawnProcess } from '@orca/process-host'
import { isOwnSleepLockObeyed } from './linux-sleep-lock-support'
import { APP_NAME } from '../../shared/quibo/branding'

export const LINUX_LID_SLEEP_ASSERTION_RETRY_MS = 30_000
// Consecutive failures double the retry delay up to this many base delays.
const MAX_RETRY_BACKOFF_FACTOR = 16

type Logger = Pick<Console, 'debug' | 'warn'>

type SystemdInhibitErrorListener = (error: Error & { code?: string }) => void
type SystemdInhibitExitListener = (code: number | null, signal: NodeJS.Signals | null) => void

type SystemdInhibitProcess = {
  kill: () => boolean
  stdin: {
    destroy(): void
    write(chunk: string): unknown
    on(event: 'error', listener: SystemdInhibitErrorListener): void
  } | null
  stdout: { once(event: 'data', listener: () => void): void } | null
  on(event: 'error', listener: SystemdInhibitErrorListener): void
  on(event: 'exit', listener: SystemdInhibitExitListener): void
  on(event: 'close', listener: () => void): void
  off(event: 'error', listener: SystemdInhibitErrorListener): void
  off(event: 'exit', listener: SystemdInhibitExitListener): void
  off(event: 'close', listener: () => void): void
  pid?: number
}

type SystemdInhibitSpawn = (
  command: string,
  args: string[],
  options: { stdio: ['pipe', 'pipe', 'ignore']; windowsHide: true; shell?: false }
) => SystemdInhibitProcess

type LinuxLidSleepAssertionOptions = {
  logger?: Logger
  now?: () => number
  /** The lock turned out to be enough alone, so start() now returns true. */
  onLockObeyed?: (reason: string) => void
  onUnexpectedFailure?: (reason: string) => void
  platform?: NodeJS.Platform
  spawn?: SystemdInhibitSpawn
}

export class LinuxLidSleepAssertion {
  private readonly logger: Logger
  private readonly now: () => number
  private readonly onUnexpectedFailure: (reason: string) => void
  private readonly platform: NodeJS.Platform
  private readonly spawn: SystemdInhibitSpawn
  private child: SystemdInhibitProcess | null = null
  private childStartedAt: number | null = null
  private consecutiveFailures = 0
  private retryNotBefore: number | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private systemdInhibitUnavailable = false
  private lockObeyed = false
  private lockedChild: SystemdInhibitProcess | null = null
  private readonly onLockObeyed: (reason: string) => void
  private lastFailureKey: string | null = null
  private warnedForLastFailure = false
  private readonly intentionalStops = new WeakSet<SystemdInhibitProcess>()
  private readonly reportedFailures = new WeakSet<SystemdInhibitProcess>()
  private readonly childCleanups = new WeakMap<SystemdInhibitProcess, () => void>()

  constructor(options: LinuxLidSleepAssertionOptions = {}) {
    this.logger = options.logger ?? console
    this.now = options.now ?? Date.now
    this.onUnexpectedFailure = options.onUnexpectedFailure ?? (() => {})
    this.onLockObeyed = options.onLockObeyed ?? (() => {})
    this.platform = options.platform ?? process.platform
    this.spawn =
      options.spawn ?? ((program, args, { stdio }) => spawnProcess({ program, args, stdio }))
  }

  /** Returns whether the lock keeps the computer awake by itself, letting the display go. */
  start(reason: string, keepScreenOn = false): boolean {
    this.acquire(reason)
    return (
      !keepScreenOn && this.lockObeyed && this.child !== null && this.child === this.lockedChild
    )
  }

  private acquire(reason: string): void {
    if (this.platform !== 'linux' || this.child || this.systemdInhibitUnavailable) {
      return
    }
    if (this.retryNotBefore !== null && this.now() < this.retryNotBefore) {
      this.scheduleRetry()
      return
    }

    let child: SystemdInhibitProcess
    try {
      // logind may ignore sleep inhibitors for lid events; acquire both locks.
      child = this.spawn(
        'systemd-inhibit',
        [
          '--what=sleep:handle-lid-switch',
          `--who=${APP_NAME}`,
          '--why=Agents are working',
          '--mode=block',
          // EOF releases the inhibitor even when Orca is killed without running cleanup.
          'cat'
        ],
        {
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true
        }
      )
    } catch (error) {
      this.handleFailure('spawn-error', reason, error, 'spawn-error')
      return
    }

    this.child = child
    this.childStartedAt = this.now()
    const onError: SystemdInhibitErrorListener = (error) => {
      this.handleChildFailure(
        child,
        `error:${String(error.code ?? error.message)}`,
        'error',
        reason,
        error
      )
    }
    const onExit: SystemdInhibitExitListener = (code, signal) => {
      this.handleChildFailure(child, `exit:${String(code)}:${String(signal)}`, 'exit', reason, {
        code,
        signal
      })
    }
    const onClose = (): void => this.detachChildListeners(child)
    this.childCleanups.set(child, () => {
      child.off('error', onError)
      child.off('exit', onExit)
      child.off('close', onClose)
    })
    child.on('error', onError)
    child.on('exit', onExit)
    child.on('close', onClose)
    child.stdin?.on('error', onError)
    // Not a held lock yet: systemd-inhibit runs cat only once logind grants it, so cat's echo proves it.
    child.stdout?.once('data', () => void this.onLocked(child))
    child.stdin?.write('\n')
    this.resetRetrySuppression()
  }

  private async onLocked(child: SystemdInhibitProcess): Promise<void> {
    if (this.child !== child) {
      return
    }
    this.lockedChild = child
    this.lockObeyed = await isOwnSleepLockObeyed()
    if (this.lockObeyed && this.child === child) {
      this.onLockObeyed('linux-lock-obeyed')
    }
  }

  stop(_reason: string): void {
    this.resetRetrySuppression()
    if (!this.child) {
      return
    }
    const child = this.child
    this.resetFailureStreakIfHeld()
    this.child = null
    this.childStartedAt = null
    // Pipe and child errors can arrive after stop; close ends both event sources.
    this.intentionalStops.add(child)
    try {
      if (child.stdin) {
        child.stdin.destroy()
      } else {
        child.kill()
      }
    } catch (error) {
      if (!isEsrchError(error)) {
        this.logger.warn('[agent-awake] failed to stop Linux lid sleep assertion', { error })
      }
    }
  }

  dispose(): void {
    this.stop('dispose')
  }

  private handleChildFailure(
    child: SystemdInhibitProcess,
    failureKey: string,
    failureType: 'error' | 'exit',
    startReason: string,
    details: unknown
  ): void {
    child.stdin?.destroy()
    if (this.intentionalStops.has(child)) {
      return
    }
    if (this.reportedFailures.has(child)) {
      return
    }
    this.reportedFailures.add(child)
    if (this.child === child) {
      this.resetFailureStreakIfHeld()
      this.child = null
      this.childStartedAt = null
    }
    this.handleFailure(failureKey, startReason, details, failureType)
  }

  private detachChildListeners(child: SystemdInhibitProcess): void {
    const cleanup = this.childCleanups.get(child)
    if (!cleanup) {
      return
    }
    cleanup()
    this.childCleanups.delete(child)
  }

  private handleFailure(
    failureKey: string,
    reason: string,
    details: unknown,
    failureType: 'error' | 'exit' | 'spawn-error'
  ): void {
    if (isMissingSystemdInhibit(details)) {
      this.systemdInhibitUnavailable = true
      this.resetRetrySuppression()
      this.logFailure('systemd-inhibit-missing', reason, details, failureType)
      return
    }
    this.logFailure(failureKey, reason, details, failureType)
    this.consecutiveFailures += 1
    this.retryNotBefore =
      this.now() +
      LINUX_LID_SLEEP_ASSERTION_RETRY_MS *
        Math.min(2 ** (this.consecutiveFailures - 1), MAX_RETRY_BACKOFF_FACTOR)
    this.scheduleRetry()
    this.onUnexpectedFailure('linux-lid-assertion-failure')
  }

  private logFailure(
    failureKey: string,
    reason: string,
    details: unknown,
    failureType: 'error' | 'exit' | 'spawn-error'
  ): void {
    const payload = {
      reason,
      failureType,
      details
    }
    if (this.lastFailureKey === failureKey && this.warnedForLastFailure) {
      this.logger.debug('[agent-awake] Linux lid sleep assertion failed repeatedly', payload)
      return
    }
    this.lastFailureKey = failureKey
    this.warnedForLastFailure = true
    this.logger.warn('[agent-awake] Linux lid sleep assertion failed', payload)
  }

  // Only a lock held for a retry interval ends the streak; idle/active cycles keep it.
  private resetFailureStreakIfHeld(): void {
    if (
      this.childStartedAt !== null &&
      this.now() - this.childStartedAt >= LINUX_LID_SLEEP_ASSERTION_RETRY_MS
    ) {
      this.lastFailureKey = null
      this.warnedForLastFailure = false
      this.consecutiveFailures = 0
    }
  }

  private scheduleRetry(): void {
    if (this.retryNotBefore === null || this.retryTimer) {
      return
    }
    const retryDelay = Math.max(0, this.retryNotBefore - this.now())
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.onUnexpectedFailure('linux-lid-assertion-retry')
    }, retryDelay)
    if (typeof this.retryTimer.unref === 'function') {
      this.retryTimer.unref()
    }
  }

  private resetRetrySuppression(): void {
    this.retryNotBefore = null
    if (!this.retryTimer) {
      return
    }
    clearTimeout(this.retryTimer)
    this.retryTimer = null
  }
}

function isMissingSystemdInhibit(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function isEsrchError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ESRCH'
  )
}
