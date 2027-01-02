import { trackSshConnectionChannelLifetime } from './ssh-connection-channel-lifetime'
import { CONNECT_TIMEOUT_MS } from '../ssh-connection-timing'
import { createSshOperationAbortError } from '../ssh-exec-options'
import { isSshSessionLimitError } from '../ssh-session-limit-error'

// Upper bound on waiting for an aborted channel's open/close to settle before rejecting anyway.
const ABORTED_CHANNEL_CLOSE_GRACE_MS = 5_000

// MaxSessions refusal ran no command, so bounded open retry is safe.
const SESSION_LIMIT_OPEN_RETRIES = 4
const SESSION_LIMIT_OPEN_RETRY_DELAY_MS = 150

/** Open timeout is lost contact, never a negative host answer. */
function sshChannelOpenTimeoutError(message: string): Error {
  return Object.assign(new Error(message), { name: 'SshChannelOpenTimeoutError' })
}

/** Resolves early when `signal` aborts. */
function waitBeforeRetry(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const onDelayDone = (): void => {
      clearTimeout(delayTimer)
      signal?.removeEventListener('abort', onDelayDone)
      resolve()
    }
    const delayTimer = setTimeout(onDelayDone, SESSION_LIMIT_OPEN_RETRY_DELAY_MS)
    signal?.addEventListener('abort', onDelayDone, { once: true })
  })
}

export async function openSshSessionChannelWithRetry<T>(
  open: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < SESSION_LIMIT_OPEN_RETRIES; attempt++) {
    if (attempt > 0) {
      // Abort must interrupt backoff immediately.
      if (!signal?.aborted) {
        await waitBeforeRetry(signal)
      }
      if (signal?.aborted) {
        throw createSshOperationAbortError()
      }
    }
    try {
      return await open()
    } catch (err) {
      if (!isSshSessionLimitError(err)) {
        throw err
      }
      lastError = err
    }
  }
  throw lastError
}

type DiscardableChannel = Partial<NodeJS.EventEmitter> & {
  resume?: () => void
  stderr?: Partial<NodeJS.EventEmitter> & { resume?: () => void }
}

/** Closes a channel no caller will ever get. */
function discardChannel(
  channel: DiscardableChannel,
  close: () => void,
  onClosed?: () => void
): void {
  const swallowLateError = (): void => {}
  channel.on?.('error', swallowLateError)
  channel.stderr?.on?.('error', swallowLateError)
  if (onClosed) {
    channel.once?.('close', onClosed)
  }
  // Drain discarded streams for CHANNEL_CLOSE and own errors no caller can observe.
  channel.resume?.()
  channel.stderr?.resume?.()
  try {
    close()
  } catch {
    // Nobody holds this channel, so nobody can act on a failed close.
  }
}

/** Discards the channel of an aborted open; `done` runs once the host closed it, or after a grace time without `onClosed`. */
function discardAbortedChannel(
  channel: DiscardableChannel,
  close: () => void,
  onClosed: () => void,
  done: () => void
): void {
  let finished = false
  const finish = (): void => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(closeGraceTimer)
    channel.removeListener?.('close', confirmAndFinish)
    done()
  }
  const confirmAndFinish = (): void => {
    onClosed()
    finish()
  }
  // Bound waiting when the host never confirms close.
  const closeGraceTimer = setTimeout(finish, ABORTED_CHANNEL_CLOSE_GRACE_MS)
  if (typeof channel.once === 'function') {
    channel.once('close', confirmAndFinish)
  }
  // Drain before waiting for close because ssh2 withholds it until streams are consumed.
  discardChannel(channel, close)
  if (typeof channel.once !== 'function') {
    finish()
  }
}

export function waitForSshChannelOpen<T>(
  timeoutMessage: string,
  register: (callback: (error: Error | undefined, value: T) => void) => void,
  cleanupLateValue?: (value: T) => void,
  signal?: AbortSignal,
  trackRemoteCommandTermination = false,
  onUnhandledError?: (error: Error) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    type ChannelOpenTerminationError = Error & { sshChannelCloseConfirmed: boolean }
    let settled = false
    let unconfirmedOpenError: ChannelOpenTerminationError | null = null
    const confirmChannelClosed = (): void => {
      if (unconfirmedOpenError) {
        unconfirmedOpenError.sshChannelCloseConfirmed = true
      }
    }
    const markOpenUnconfirmed = (error: Error): Error => {
      if (!trackRemoteCommandTermination) {
        return error
      }
      unconfirmedOpenError = Object.assign(error, { sshChannelCloseConfirmed: false })
      return unconfirmedOpenError
    }
    // Abort requests close, but settle only after a late opened channel releases its MaxSessions slot.
    let abortRequested = false
    let abortDeadlineTimer: NodeJS.Timeout | undefined
    const cleanup = (): void => {
      clearTimeout(timer)
      clearTimeout(abortDeadlineTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      abortRequested = true
      // Bound abort wait even if the hung socket never invokes its open callback.
      abortDeadlineTimer = setTimeout(() => {
        settled = true
        cleanup()
        reject(markOpenUnconfirmed(createSshOperationAbortError()))
      }, ABORTED_CHANNEL_CLOSE_GRACE_MS)
    }
    const timer = setTimeout(() => {
      settled = true
      cleanup()
      reject(
        markOpenUnconfirmed(
          abortRequested
            ? createSshOperationAbortError()
            : sshChannelOpenTimeoutError(timeoutMessage)
        )
      )
    }, CONNECT_TIMEOUT_MS)
    const finish = (error: Error | undefined, value?: T): void => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every member is optional and checked before use.
      const channel = value as DiscardableChannel
      // Late channels still need lifetime error ownership after caller timeout.
      if (!error && value !== undefined) {
        trackSshConnectionChannelLifetime(value, onUnhandledError)
      }
      if (settled) {
        // Close channels opened after timeout so no unowned session leaks.
        if (!error && value !== undefined) {
          discardChannel(channel, () => cleanupLateValue?.(value), confirmChannelClosed)
        }
        return
      }
      settled = true
      cleanup()
      if (abortRequested) {
        if (!error && value !== undefined) {
          const abortError = markOpenUnconfirmed(createSshOperationAbortError())
          discardAbortedChannel(
            channel,
            () => cleanupLateValue?.(value),
            confirmChannelClosed,
            () => reject(abortError)
          )
        } else {
          reject(createSshOperationAbortError())
        }
        return
      }
      if (error) {
        reject(error)
        return
      }
      resolve(value as T)
    }
    if (signal?.aborted) {
      // No open is in flight yet, so failing fast leaks nothing.
      cleanup()
      reject(createSshOperationAbortError())
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      // Bound channel open itself; higher-level exec/SFTP timers begin only after callback.
      register(finish)
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
