import { RELAY_REQUEST_NOT_FORWARDED } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { withRelayedHostedPageCapabilities } from '#shared/browser/runtime/page-hosting-runtime-capabilities'
import {
  readTerminalStreamFrameId,
  writeTerminalStreamFrameId
} from '#shared/terminal/stream/terminal-stream-protocol'
import { isPlainRecord } from '#shared/validation/plain-record'

/** Late replies to timed-out or aborted internal probes are swallowed for 60s without background timers. */
const RELAY_SWALLOW_TOMBSTONE_TTL_MS = 60_000
/** Maximum retained swallow tombstones per live relay link (oldest evicted FIFO). */
const RELAY_MAX_SWALLOW_TOMBSTONES = 256

type RelayForwarding = { forwarded: boolean }

// Clients of these act differently once they know the request never left the relay.
const FORWARDING_TRACKED_METHODS = new Set(['bots.access.redeem', 'folderWorkspace.create'])

type RelayedPhoneTextReply = {
  frame: string
  method?: string
}

/** Renumber host stream ids: each host starts at 1, but the phone routes all binary frames on one socket. */
export class RelayedPhoneReplies {
  // Relay-owned requests have no phone awaiting their replies.
  private readonly openRequests = new Map<
    string,
    {
      hostStreamIds: number[]
      swallow: boolean
      ambiguous?: boolean
      forwarding?: RelayForwarding
      method?: string
      onBinaryChannel?: boolean
      browserScreencast?: () => boolean
      rewriteStatusResult?: (result: Record<string, unknown>) => boolean
      settle?: (reply: unknown) => void
      cancel?: () => void
    }
  >()
  // Bounded FIFO + TTL tombstones for timed-out, aborted, or fire-and-forget internal relay probes.
  private readonly swallowTombstones = new Map<string, number>()
  private readonly desktopStreamIds = new Map<number, number>()
  // Run once when a forwarded request's stream ends (its relayed binary channel closes).
  private readonly finishHooks = new Map<string, () => void>()

  constructor(private readonly allocateStreamId: () => number) {}

  noteForwarded(
    requestId: string,
    options: {
      method?: string
      onBinaryChannel?: boolean // its binary frames keep the host's stream ids, so its events do
      swallowReplies?: boolean
      browserScreencast?: () => boolean
      rewriteStatusResult?: (result: Record<string, unknown>) => boolean
    } = {}
  ): RelayForwarding | undefined {
    const previous = this.openRequests.get(requestId)
    if (previous && !previous.swallow) {
      previous.cancel?.()
    }
    if (options.swallowReplies === true) {
      this.openRequests.delete(requestId)
      this.recordSwallowTombstone(requestId)
      return
    }
    this.pruneSwallowTombstones()
    this.swallowTombstones.delete(requestId)
    // Reusing an in-flight ID makes it impossible to say which request was refused.
    const forwarding =
      options.method &&
      FORWARDING_TRACKED_METHODS.has(options.method) &&
      !this.openRequests.has(requestId)
        ? { forwarded: false }
        : undefined
    this.openRequests.set(requestId, {
      hostStreamIds: [],
      forwarding,
      swallow: false,
      ambiguous: previous !== undefined,
      method: options.method,
      onBinaryChannel: options.onBinaryChannel,
      browserScreencast: options.browserScreencast,
      rewriteStatusResult: options.rewriteStatusResult
    })
    return forwarding
  }

  request(
    id: string,
    send: () => boolean,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (signal?.aborted) {
      return Promise.reject(new Error('The relayed request was cancelled.'))
    }
    if (timeoutMs <= 0) {
      return Promise.reject(new Error('Timed out confirming the executing Orca server.'))
    }
    return new Promise((resolve, reject) => {
      let settled = false
      const finishPending = (outcome: () => void, keepSwallow: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.openRequests.delete(id)
        if (keepSwallow) {
          // Keep swallowing late host replies so aborted or timed-out internal probes never leak to the phone.
          this.recordSwallowTombstone(id)
        }
        outcome()
      }
      const onAbort = (): void => {
        finishPending(() => reject(new Error('The relayed request was cancelled.')), true)
      }
      const timer = setTimeout(() => {
        finishPending(
          () => reject(new Error('Timed out confirming the executing Orca server.')),
          true
        )
      }, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pruneSwallowTombstones()
      this.swallowTombstones.delete(id)
      this.openRequests.set(id, {
        hostStreamIds: [],
        swallow: true,
        settle: (reply) => {
          finishPending(() => resolve(reply), false)
        },
        cancel: () => {
          finishPending(
            () => reject(new Error('The executing Orca server connection changed.')),
            false
          )
        }
      })
      try {
        if (!send()) {
          finishPending(
            () => reject(new Error('The executing Orca server connection changed.')),
            false
          )
        }
      } catch (error) {
        finishPending(() => reject(error), false)
      }
    })
  }

  /** A request the relay dropped before sending (its client closed the channel): forgotten now,
   *  not at the link's end. The client closed it, so no reply is owed. */
  cancel(requestId: string): void {
    this.finish(requestId, [])
  }

  onFinish(requestId: string, hook: () => void): void {
    this.finishHooks.set(requestId, hook)
  }

  observeReply(requestId: string, settle: (reply: unknown) => void): void {
    const open = this.openRequests.get(requestId)
    if (!open || open.swallow || open.ambiguous) {
      settle(undefined)
      return
    }
    open.settle = settle
    open.cancel = () => settle(undefined)
  }

  takeOpenRequests(): [string, { forwarding?: RelayForwarding; method?: string }][] {
    const requests = [...this.openRequests].filter(([, open]) => !open.swallow)
    for (const open of this.openRequests.values()) {
      open.cancel?.()
    }
    this.openRequests.clear()
    this.swallowTombstones.clear()
    this.desktopStreamIds.clear()
    this.finishHooks.clear()
    return requests
  }

  /** Return the phone frame and originating RPC method (omitted for stream events/unmatched frames), or null to drop it. */
  text(plaintext: string): RelayedPhoneTextReply | null {
    this.pruneSwallowTombstones()
    let parsed: unknown
    try {
      parsed = JSON.parse(plaintext)
    } catch {
      return { frame: plaintext }
    }
    if (!isPlainRecord(parsed) || typeof parsed.id !== 'string') {
      return { frame: plaintext }
    }
    // A reply from the target cannot establish that the desktop never forwarded a request.
    if (
      parsed.ok === false &&
      isPlainRecord(parsed.error) &&
      typeof parsed.error.data === 'string' &&
      parsed.error.data.startsWith(RELAY_REQUEST_NOT_FORWARDED)
    ) {
      delete parsed.error.data
      plaintext = JSON.stringify(parsed)
    }
    const open = this.openRequests.get(parsed.id)
    if (!open) {
      if (this.swallowTombstones.has(parsed.id)) {
        if (
          parsed.streaming !== true ||
          (isPlainRecord(parsed.result) && parsed.result.type === 'end')
        ) {
          this.swallowTombstones.delete(parsed.id)
        }
        return null
      }
      return { frame: plaintext }
    }
    open.settle?.(parsed)
    const result = parsed.result
    let rewritten = false
    if (
      open.browserScreencast?.() &&
      parsed.ok === true &&
      isPlainRecord(result) &&
      Array.isArray(result.capabilities)
    ) {
      // This desktop renders the host's pages and serves their screencast and page controls itself.
      const capabilities = withRelayedHostedPageCapabilities(result.capabilities)
      if (capabilities) {
        result.capabilities = capabilities
        rewritten = true
      }
    }
    if (parsed.ok === true && isPlainRecord(result) && open.rewriteStatusResult?.(result)) {
      rewritten = true
    }
    if (!open.onBinaryChannel && isPlainRecord(result) && typeof result.streamId === 'number') {
      result.streamId = this.desktopStreamId(result.streamId, open.hostStreamIds)
      rewritten = true
    }
    // Unsubscribe sends no end; cap retained streams until link closure.
    if (parsed.streaming !== true || (isPlainRecord(result) && result.type === 'end')) {
      this.finish(parsed.id, open.hostStreamIds)
    }
    if (open.swallow) {
      return null
    }
    const frame = rewritten ? JSON.stringify(parsed) : plaintext
    // Stream events default to normal priority so bulk streams cannot occupy the high lane.
    return parsed.streaming === true || !open.method ? { frame } : { frame, method: open.method }
  }

  /** Drop terminal frames for streams never announced to the phone. */
  binary(bytes: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> | null {
    const hostStreamId = readTerminalStreamFrameId(bytes)
    if (hostStreamId === null) {
      return bytes
    }
    const desktopStreamId = this.desktopStreamIds.get(hostStreamId)
    if (desktopStreamId === undefined) {
      return null
    }
    writeTerminalStreamFrameId(bytes, desktopStreamId)
    return bytes
  }

  private desktopStreamId(hostStreamId: number, requestStreamIds: number[]): number {
    const known = this.desktopStreamIds.get(hostStreamId)
    if (known !== undefined) {
      return known
    }
    const allocated = this.allocateStreamId()
    this.desktopStreamIds.set(hostStreamId, allocated)
    requestStreamIds.push(hostStreamId)
    return allocated
  }

  private finish(requestId: string, hostStreamIds: number[]): void {
    this.openRequests.delete(requestId)
    const hook = this.finishHooks.get(requestId)
    this.finishHooks.delete(requestId)
    hook?.()
    for (const hostStreamId of hostStreamIds) {
      this.desktopStreamIds.delete(hostStreamId)
    }
  }

  private recordSwallowTombstone(requestId: string): void {
    const now = Date.now()
    // Re-insert so Map iteration order tracks recency for FIFO eviction.
    this.swallowTombstones.delete(requestId)
    this.swallowTombstones.set(requestId, now)
    this.pruneSwallowTombstones(now)
  }

  private pruneSwallowTombstones(now?: number): void {
    if (this.swallowTombstones.size === 0) {
      return
    }
    const cutoffNow = now ?? Date.now()
    for (const [id, swallowedAt] of this.swallowTombstones) {
      if (
        cutoffNow - swallowedAt < RELAY_SWALLOW_TOMBSTONE_TTL_MS &&
        this.swallowTombstones.size <= RELAY_MAX_SWALLOW_TOMBSTONES
      ) {
        break
      }
      this.swallowTombstones.delete(id)
    }
  }
}
