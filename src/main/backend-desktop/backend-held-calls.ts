import type { BackendPortRpcCallOptions } from '#shared/backend/backend-port-rpc'
import { backendRoleMessages, isBackendUnavailable } from './backend-supervisor-state'

export type BackendControlCallOptions = BackendPortRpcCallOptions & {
  /** An unsent call waits out an outage. Unset: it fails or waits as if nothing could be held. */
  holdUntilBack?: boolean
  /** A held call whose answer was lost goes out again: it only reads, or the core answers from its record. */
  sendAgain?: boolean
}

const HOLD_LIMIT_MS = 20_000
/** The control lane's own queue limit, so every held change can go out on return. */
const MAX_HELD_CHANGES = 256
const MAX_LOSSES = 3

type HeldCall = { isRead: boolean; finish: (retry: boolean) => void }

const disconnected = (): Error => new Error(backendRoleMessages('runtime').disconnected)

/** Calls that wait for the next ready core, released first in, first out. Reads repeat; a change goes out once. */
export class BackendHeldCalls {
  private readonly held = new Set<HeldCall>()
  private heldChanges = 0
  private away = false
  private changesRefused = false
  private failedStarts = 0
  private deadline: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly core: { isRunning(): boolean; isReady(): boolean; control(): object | null }
  ) {}

  onLost(wasReady: boolean): void {
    if (!wasReady && ++this.failedStarts === MAX_LOSSES) {
      this.refuse(true)
    }
    this.begin()
  }

  onReady(): void {
    clearTimeout(this.deadline)
    this.away = this.changesRefused = false
    this.failedStarts = 0
    this.release(true, true)
  }

  get gaveUp(): boolean {
    return this.away && this.changesRefused
  }

  /** Until the next ready core, every change fails at once. */
  refuse(includeReads: boolean): void {
    clearTimeout(this.deadline)
    this.changesRefused = true
    this.release(false, includeReads)
  }

  /** Null: send now. Otherwise the wait for the next ready core, or its refusal. */
  admit(isRead: boolean, signal?: AbortSignal): Promise<void> | null {
    // Past the limit a read still reaches a starting core, as it did before changes could wait.
    if (!this.away || !this.core.isRunning() || (isRead && this.failedStarts >= MAX_LOSSES)) {
      return null
    }
    if (!isRead && (this.changesRefused || this.heldChanges >= MAX_HELD_CHANGES)) {
      return Promise.reject(disconnected())
    }
    return new Promise((resolve, reject) => {
      const abort = (): void => call.finish(false)
      const call: HeldCall = {
        isRead,
        finish: (retry) => {
          this.held.delete(call)
          this.heldChanges -= isRead ? 0 : 1
          signal?.removeEventListener('abort', abort)
          if (retry) {
            resolve()
          } else {
            reject(disconnected())
          }
        }
      }
      this.held.add(call)
      this.heldChanges += isRead ? 0 : 1
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  async run(
    isRead: boolean,
    options: BackendControlCallOptions | undefined,
    signal: AbortSignal | undefined,
    send: (options: BackendPortRpcCallOptions, again: boolean) => Promise<unknown>
  ): Promise<unknown> {
    let attempts = 0
    let again = false
    const dispatch = options?.dispatch ?? {}
    for (;;) {
      signal?.throwIfAborted()
      const back = this.admit(isRead, signal)
      if (back) {
        await back
      }
      const control = this.core.control()
      const wasReady = this.core.isReady()
      delete dispatch.sent
      try {
        return await send({ ...options, dispatch }, again)
      } catch (error) {
        const sentNow = dispatch.sent === true
        again ||= sentNow
        // Also for a refusal while it waits again: an earlier attempt may have been done.
        dispatch.sent = again || undefined
        attempts += wasReady || sentNow ? 1 : 0
        if (
          !isBackendUnavailable(error) ||
          'code' in error || // the core answered
          !this.core.isRunning() ||
          signal?.aborted ||
          (sentNow && !isRead && !options?.sendAgain) ||
          attempts >= MAX_LOSSES ||
          (isRead && this.failedStarts >= MAX_LOSSES)
        ) {
          throw error
        }
        // A stalled port closes before the child exits.
        if (control && this.core.control() === control) {
          this.begin()
        }
      }
    }
  }

  private begin(): void {
    if (!this.away) {
      this.away = true
      this.deadline = setTimeout(() => this.refuse(false), HOLD_LIMIT_MS)
    }
  }

  private release(retry: boolean, includeReads: boolean): void {
    for (const call of this.held) {
      if (includeReads || !call.isRead) {
        call.finish(retry)
      }
    }
  }
}
