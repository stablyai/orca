import type { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import type { ProviderRelayExit } from '../daemon/protocol/daemon-provider-relay-protocol'
import { isProviderExitSignal, notifyProviderChild } from '../provider-process/provider-child'
import { letGoOfExitedRelay } from './relayed-provider-input'
import type { RelayedProviderOutput } from './relayed-provider-output'

/** A reader paused this long past an exit (a stuck journal drain) no longer holds the exit back. */
export const EXIT_AFTER_OUTPUT_WAIT_MS = 10_000

export type ParkedRelayExit = { exit: ProviderRelayExit; lost: boolean }

/**
 * Tracks an exit parked behind held replay output and arms a bounded stall timeout only when output
 * release stalls (paused or backpressured) so a progressing replay finishes without truncation.
 */
export class RelayedProviderParkedExit {
  private parked: ParkedRelayExit | null = null
  private releasing = false
  private stalled = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly waitMs: number,
    private readonly onTimeout: (parked: ParkedRelayExit) => void
  ) {}

  park(exit: ProviderRelayExit, lost: boolean): void {
    this.parked ??= { exit, lost }
    if (this.releasing && this.stalled) {
      this.arm()
    }
  }

  markReleasing(): void {
    this.releasing = true
    if (this.parked && this.stalled) {
      this.arm()
    }
  }

  noteProgress(): void {
    this.stalled = false
    this.clear()
  }

  noteStalled(): void {
    this.stalled = true
    if (this.releasing && this.parked) {
      this.arm()
    }
  }

  take(): ParkedRelayExit | null {
    this.clear()
    this.stalled = false
    const current = this.parked
    this.parked = null
    return current
  }

  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  rearmIfStalled(): void {
    if (this.releasing && this.stalled && this.parked) {
      this.arm()
    }
  }

  private arm(): void {
    if (this.timer !== null || !this.parked) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.stalled = false
      const current = this.parked
      this.parked = null
      if (current) {
        this.onTimeout(current)
      }
    }, this.waitMs)
    this.timer.unref?.()
  }
}

/** Closes relayed stdio, waits for taken records unless already timed out, and emits exit/close. */
export function finalizeRelayedExit(options: {
  child: EventEmitter
  stdout: Readable
  stderr: Readable
  stdin: Writable
  output: Pick<RelayedProviderOutput, 'allTaken' | 'settle' | 'stop'>
  unbind: () => void
  exit: ProviderRelayExit
  waitMs: number
}): NodeJS.Signals | null {
  const { child, stdout, stderr, stdin, output, unbind, exit, waitMs } = options
  const signalCode = isProviderExitSignal(exit.signal) ? exit.signal : null
  if (exit.stderrTail) {
    stderr.push(exit.stderrTail)
  }
  stderr.push(null)
  stdout.push(null)
  stdin.destroy()
  // The chat hears of the exit only after its reader took the last output (a paused reader
  // would otherwise end the turn before its last lines), and then a turn later still.
  const taken = waitMs > 0 ? output.allTaken(waitMs) : Promise.resolve()
  void taken.then(() => letGoOfExitedRelay(output, unbind))
  void taken.then(() =>
    setImmediate(() => {
      notifyProviderChild(child, 'exit', exit.code, signalCode)
      setImmediate(() => notifyProviderChild(child, 'close', exit.code, signalCode))
    })
  )
  return signalCode
}
