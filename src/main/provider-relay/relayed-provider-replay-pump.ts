import type { Readable } from 'node:stream'
import type { HeldOutputLine, RelayedProviderHeldOutput } from './relayed-provider-held-output'

/**
 * A held replay is handed on in slices of about this much text, yielding between them: the
 * stream hands a slice to its reader in one run, so the slice bounds main's longest run.
 */
const RELEASE_SLICE_CHARS = 64 * 1024

export type ReplayPumpHandle = {
  done: Promise<void>
  stop: () => void
}

/**
 * Pumps held replay entries onto `stdout` in bounded slices, honoring `stdout.push()` backpressure,
 * `stdout.isPaused()`, `stop()`, and stream close so paused or closed consumers stop downstream work.
 */
export function startHeldReplayPump(options: {
  stdout: Readable
  held: () => RelayedProviderHeldOutput | null
  stopped: () => boolean
  push: (entry: HeldOutputLine) => boolean
  onProgress?: () => void
  onStalled?: () => void
  onFinish: (complete: boolean) => void
}): ReplayPumpHandle | null {
  const { stdout } = options
  const stdoutClosed = (): boolean => stdout.destroyed || stdout.readableEnded

  if (!options.held() || options.stopped() || stdoutClosed()) {
    return null
  }

  let stopNow: () => void = () => {}
  let finished = false
  const done = new Promise<void>((resolve) => {
    const hadOwnRead = Object.hasOwn(stdout, '_read')
    const originalRead = stdout._read
    let immediate: ReturnType<typeof setImmediate> | null = null
    let waitingForConsumer = false

    const finish = (complete: boolean): void => {
      if (finished) {
        return
      }
      finished = true
      if (immediate !== null) {
        clearImmediate(immediate)
        immediate = null
      }
      stdout.off('resume', onResume)
      stdout.off('close', onClose)
      if (stdout._read === wrappedRead) {
        if (hadOwnRead) {
          stdout._read = originalRead
        } else {
          Reflect.deleteProperty(stdout, '_read')
        }
      }
      options.onFinish(complete)
      resolve()
    }

    const scheduleSlice = (): void => {
      if (finished || immediate !== null) {
        return
      }
      immediate = setImmediate(() => {
        immediate = null
        slice()
      })
    }

    const wake = (): void => {
      if (!waitingForConsumer || finished) {
        return
      }
      if (options.stopped() || stdoutClosed()) {
        finish(false)
        return
      }
      if (stdout.isPaused()) {
        return
      }
      waitingForConsumer = false
      scheduleSlice()
    }

    const onResume = (): void => {
      wake()
    }

    const onClose = (): void => {
      finish(false)
    }

    const wrappedRead = function (this: Readable, size: number): void {
      originalRead.call(this, size)
      wake()
    }

    const slice = (): void => {
      if (finished) {
        return
      }
      if (options.stopped() || stdoutClosed()) {
        finish(false)
        return
      }
      if (!options.held()?.more) {
        finish(true)
        return
      }
      if (stdout.isPaused()) {
        waitingForConsumer = true
        options.onStalled?.()
        return
      }
      let chars = 0
      let pushedAny = false
      for (let entry = options.held()?.next(); entry; entry = options.held()?.next()) {
        if (!pushedAny) {
          pushedAny = true
          options.onProgress?.()
        }
        const ok = options.push(entry)
        if (finished || options.stopped() || stdoutClosed()) {
          finish(false)
          return
        }
        chars += entry.line.length + 1
        if (!ok || stdout.isPaused()) {
          if (options.held()?.more) {
            waitingForConsumer = true
            options.onStalled?.()
            return
          }
          break
        }
        if (chars >= RELEASE_SLICE_CHARS && options.held()?.more) {
          scheduleSlice()
          return
        }
      }
      finish(true)
    }

    stopNow = () => finish(false)
    stdout.on('resume', onResume)
    stdout.on('close', onClose)
    stdout._read = wrappedRead
    slice()
  })

  return finished ? null : { done, stop: stopNow }
}
