// Which agent sessions of a shared server subscribed to which of its resources. The child holds one
// subscription per resource for all of them: it's asked on the first subscribe, released on the last
// unsubscribe (or when that session ends), and its updates go only to the sessions that asked.
import {
  ErrorCode,
  McpError,
  type JSONRPCRequest,
  type Result
} from '@modelcontextprotocol/sdk/types.js'

/** The child answered with an error, so it kept what it held; a timeout or cancel may have reached it. */
const refused = (error: unknown): boolean =>
  error instanceof McpError &&
  error.code !== ErrorCode.RequestTimeout &&
  error.code !== ErrorCode.ConnectionClosed

export class SharedMcpResourceSubscriptions {
  /** `live` says whether a session is still open, so a refused release never revives an ended one. */
  constructor(private readonly live: (session: string) => boolean) {}

  private readonly byUri = new Map<string, Set<string>>()
  /** Sessions with at least one completed subscribe for a URI (not yet unsubscribed). */
  private readonly established = new Map<string, Set<string>>()
  /** Per-call tokens for in-flight subscribes so retired callers cannot drop a replacement subscribe. */
  private readonly pendingCalls = new Map<string, Map<string, Set<symbol>>>()
  /** The child's answer to a resource's first subscribe, which later subscribers wait on. */
  private readonly pending = new Map<string, Promise<Result>>()
  /** A replacement watch must start after the child's last unsubscribe settles. */
  private readonly leaving = new Map<string, Promise<Result>>()

  /**
   * A subscribe or unsubscribe from `session`, sent to the child (`send`) only when it changes what
   * the child holds; null for any other request. `send` runs uncancelled by a single caller's
   * `signal` so one session aborting never fails or drops another session's shared subscription.
   */
  forward(
    request: Pick<JSONRPCRequest, 'method' | 'params'>,
    session: string,
    send: () => Promise<Result>,
    options?: { signal?: AbortSignal; unsubscribe?: (uri: string) => void }
  ): Promise<Result> | null {
    const uri = request.params?.uri
    if (typeof uri !== 'string') {
      return null
    }
    if (request.method === 'resources/subscribe') {
      const signal = options?.signal
      if (signal?.aborted) {
        return Promise.reject(
          signal.reason instanceof Error ? signal.reason : new Error('Subscription aborted')
        )
      }
      const holders = this.byUri.get(uri) ?? new Set<string>()
      const first = holders.size === 0
      holders.add(session)
      this.byUri.set(uri, holders)
      const callToken = this.addPendingCall(uri, session)
      let shared: Promise<Result>
      if (!first) {
        shared = this.pending.get(uri)?.then(() => ({})) ?? Promise.resolve({})
      } else {
        const leaving = this.leaving.get(uri)
        const resume = () => (holders.size > 0 ? send() : {})
        const sent = leaving
          ? leaving.then(resume, (error: unknown) => (refused(error) ? {} : resume()))
          : send()
        this.pending.set(uri, sent)
        shared = sent.then(
          (result) => {
            if (this.pending.get(uri) === sent) {
              this.pending.delete(uri)
            }
            return result
          },
          (error: unknown) => {
            // The child holds nothing, so neither does anyone who joined while it was asked.
            if (this.pending.get(uri) === sent) {
              this.pending.delete(uri)
            }
            if (this.byUri.get(uri) === holders) {
              this.byUri.delete(uri)
              this.established.delete(uri)
              this.pendingCalls.delete(uri)
            }
            throw error
          }
        )
      }
      if (!signal) {
        return shared.then(
          (result) => {
            this.completePendingCall(uri, session, callToken)
            return result
          },
          (error: unknown) => {
            this.removePendingCall(uri, session, callToken)
            throw error
          }
        )
      }
      return this.awaitWithCallerAbort(
        uri,
        session,
        callToken,
        shared,
        signal,
        options?.unsubscribe
      )
    }
    if (request.method === 'resources/unsubscribe') {
      return this.drop(uri, session) ? this.unsubscribe(uri, send, session) : Promise.resolve({})
    }
    return null
  }

  /** Lets `session` abort its own wait without aborting the child's shared subscribe for others. */
  private awaitWithCallerAbort(
    uri: string,
    session: string,
    callToken: symbol,
    shared: Promise<Result>,
    signal: AbortSignal,
    unsubscribe?: (uri: string) => void
  ): Promise<Result> {
    return new Promise<Result>((resolve, reject) => {
      const onAbort = (): void => {
        const removed = this.removePendingCall(uri, session, callToken)
        if (removed.found) {
          const stillNeeded =
            removed.remaining > 0 || this.established.get(uri)?.has(session) === true
          if (!stillNeeded) {
            const wasLast = this.drop(uri, session)
            if (wasLast && unsubscribe) {
              const cleanup = () => {
                if (!this.byUri.has(uri) && !this.leaving.has(uri)) {
                  unsubscribe(uri)
                }
              }
              const leaving = this.leaving.get(uri)
              if (leaving) {
                void leaving.catch((error: unknown) => {
                  if (refused(error)) {
                    cleanup()
                  }
                })
              } else {
                // Wait for the in-flight child subscribe to settle before releasing if nobody else joined.
                void shared.then(cleanup, () => {})
              }
            }
          }
        }
        reject(signal.reason instanceof Error ? signal.reason : new Error('Subscription aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      shared.then(
        (result) => {
          signal.removeEventListener('abort', onAbort)
          if (!signal.aborted) {
            this.completePendingCall(uri, session, callToken)
            resolve(result)
          }
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          if (!signal.aborted) {
            this.removePendingCall(uri, session, callToken)
            reject(error)
          }
        }
      )
    })
  }

  private addPendingCall(uri: string, session: string): symbol {
    const token = Symbol('subscribe')
    const bySession = this.pendingCalls.get(uri) ?? new Map<string, Set<symbol>>()
    const tokens = bySession.get(session) ?? new Set<symbol>()
    tokens.add(token)
    bySession.set(session, tokens)
    this.pendingCalls.set(uri, bySession)
    return token
  }

  private removePendingCall(
    uri: string,
    session: string,
    token: symbol
  ): { found: boolean; remaining: number } {
    const bySession = this.pendingCalls.get(uri)
    const tokens = bySession?.get(session)
    if (!tokens?.delete(token)) {
      return { found: false, remaining: tokens?.size ?? 0 }
    }
    const remaining = tokens.size
    if (remaining === 0) {
      bySession?.delete(session)
      if (bySession?.size === 0) {
        this.pendingCalls.delete(uri)
      }
    }
    return { found: true, remaining }
  }

  private completePendingCall(uri: string, session: string, token: symbol): void {
    if (this.removePendingCall(uri, session, token).found && this.byUri.get(uri)?.has(session)) {
      const done = this.established.get(uri) ?? new Set<string>()
      done.add(session)
      this.established.set(uri, done)
    }
  }

  /** The sessions an update to `uri` goes to. */
  subscribers(uri: string): ReadonlySet<string> {
    return this.byUri.get(uri) ?? new Set()
  }

  /** `session` ended: the resources only it held, which the child no longer needs to watch. */
  release(session: string): string[] {
    return [...this.byUri.keys()].filter((uri) => this.drop(uri, session))
  }

  /** The last holder lets go; a refusal hands it back unless a newer subscribe came in meanwhile. */
  async unsubscribe(uri: string, send: () => Promise<Result>, session?: string): Promise<Result> {
    // If the queued subscribe lost its last holder, only retry a failed release.
    const sent =
      this.leaving.get(uri)?.then(() => ({}), send) ??
      this.pending.get(uri)?.then(send, () => ({})) ??
      send()
    this.leaving.set(uri, sent)
    try {
      return await sent
    } catch (error) {
      if (
        session !== undefined &&
        this.leaving.get(uri) === sent &&
        !this.byUri.has(uri) &&
        refused(error) &&
        this.live(session)
      ) {
        this.byUri.set(uri, new Set([session]))
        this.established.set(uri, new Set([session]))
      }
      throw error
    } finally {
      if (this.leaving.get(uri) === sent) {
        this.leaving.delete(uri)
      }
    }
  }

  /** True when `session` was the last holder of `uri`. */
  private drop(uri: string, session: string): boolean {
    const done = this.established.get(uri)
    if (done?.delete(session) && done.size === 0) {
      this.established.delete(uri)
    }
    const pending = this.pendingCalls.get(uri)
    if (pending?.delete(session) && pending.size === 0) {
      this.pendingCalls.delete(uri)
    }
    const holders = this.byUri.get(uri)
    if (!holders?.delete(session)) {
      return false
    }
    if (holders.size > 0) {
      return false
    }
    this.byUri.delete(uri)
    return true
  }
}
