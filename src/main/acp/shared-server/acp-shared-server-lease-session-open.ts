// Session-open and unclosed-session teardown helpers for AcpSharedServerLease.
import type { AcpKeptSessionLike } from '../process/acp-structured-connection'
import {
  setupAcpSession,
  type AcpSessionStarted,
  type AcpSessionStartOptions
} from '../protocol/acp-session-setup'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpConnectionClosedError
} from '../transport/acp-errors'
import type { LeaseInvoker } from './acp-shared-server-lease-rpc'
import type { AcpSharedServerHost } from './acp-shared-server-types'

export function extractSessionIdFromResult(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || !('sessionId' in result)) {
    return null
  }
  return typeof result.sessionId === 'string' && result.sessionId.length > 0
    ? result.sessionId
    : null
}

/** Proves teardown only on confirmed root exit or a successful `session/close` reply — never on a
 *  dead transport whose OS process may still be running. */
export async function closeSharedServerLeaseSession(
  host: AcpSharedServerHost,
  sessionId: string | null,
  timeoutMs: number
): Promise<boolean> {
  if (!sessionId || host.exited) {
    return true
  }
  if (host.closed) {
    return false
  }
  return host
    .requestRaw('session/close', { sessionId }, timeoutMs)
    .then(() => true)
    .catch(() => host.exited)
}

export function awaitBounded(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
    void promise.then(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

export class AcpLeaseSessionTracker {
  private readonly unclosed = new Map<string, number>()
  private readonly inFlight = new Map<string, Promise<boolean>>()
  private nextGeneration = 0

  constructor(
    private readonly onReserve?: (sessionId: string) => boolean,
    private readonly onRelease?: (sessionId: string) => void
  ) {}

  get size(): number {
    return this.unclosed.size
  }

  has(sessionId: string): boolean {
    return this.unclosed.has(sessionId)
  }

  add(sessionId: string | null | undefined): boolean {
    if (!sessionId) {
      return false
    }
    if (this.onReserve && !this.onReserve(sessionId)) {
      return false
    }
    this.nextGeneration += 1
    this.unclosed.set(sessionId, this.nextGeneration)
    return true
  }

  delete(sessionId: string): void {
    if (this.unclosed.delete(sessionId)) {
      this.onRelease?.(sessionId)
    }
  }

  clear(): void {
    for (const id of this.unclosed.keys()) {
      this.onRelease?.(id)
    }
    this.unclosed.clear()
  }

  closeOne(host: AcpSharedServerHost, sessionId: string, timeoutMs: number): Promise<boolean> {
    const existing = this.inFlight.get(sessionId)
    if (existing) {
      return existing
    }
    const generation = this.unclosed.get(sessionId)
    const run = closeSharedServerLeaseSession(host, sessionId, timeoutMs)
      .then((closed) => {
        if (host.exited) {
          this.delete(sessionId)
          return true
        }
        if (closed) {
          // Guard against a delayed ack erasing a newer re-open/resume of the same sessionId.
          if (generation !== undefined && this.unclosed.get(sessionId) === generation) {
            this.delete(sessionId)
            return true
          }
          return false
        }
        return false
      })
      .finally(() => {
        if (this.inFlight.get(sessionId) === run) {
          this.inFlight.delete(sessionId)
        }
      })
    this.inFlight.set(sessionId, run)
    return run
  }

  async closeAll(host: AcpSharedServerHost, timeoutMs: number): Promise<boolean> {
    for (const sessionId of Array.from(this.unclosed.keys())) {
      if (host.exited) {
        break
      }
      const existing = this.inFlight.get(sessionId)
      if (existing) {
        await existing
      }
      if (this.unclosed.has(sessionId) && !host.exited) {
        await this.closeOne(host, sessionId, timeoutMs)
      }
    }
    if (host.exited) {
      this.clear()
    }
    return this.unclosed.size === 0 || host.exited
  }
}

export async function openSharedServerLeaseSession(input: {
  host: AcpSharedServerHost
  options: AcpSessionStartOptions
  kept?: AcpKeptSessionLike | null
  isClosed: () => boolean
  initialize: () => ReturnType<AcpSharedServerHost['initialize']>
  trackPending: <T>(promise: Promise<T>) => Promise<T>
  call: LeaseInvoker
  bindSessionId: (sessionId: string) => void
  unbindSessionId: () => void
  sessions: AcpLeaseSessionTracker
  closeTrackedSession: (sessionId: string) => void
  onStarted: (started: AcpSessionStarted) => void
  received?: (started: AcpSessionStarted) => void
}): Promise<AcpSessionStarted> {
  const { host, options, kept } = input
  if (input.isClosed()) {
    throw new AcpConnectionClosedError()
  }
  const initialized = await input.initialize()
  if (input.isClosed()) {
    throw new AcpConnectionClosedError()
  }
  if (kept) {
    return await setupAcpSession(
      initialized,
      options,
      (method, params, schema, onResponse) =>
        kept.answerStart(method, params, schema, onResponse) ??
        Promise.resolve(schema.parse({})),
      (started) => {
        if (input.isClosed()) {
          throw new AcpConnectionClosedError()
        }
        input.bindSessionId(started.sessionId)
        try {
          if (input.isClosed()) {
            throw new AcpConnectionClosedError()
          }
          input.received?.(started)
          if (input.isClosed()) {
            throw new AcpConnectionClosedError()
          }
          input.onStarted(started)
        } catch (error) {
          input.unbindSessionId()
          throw error
        }
      }
    )
  }
  const isNew = options.sessionId === undefined
  let accepted = false
  let bound = false
  if (options.sessionId !== undefined) {
    input.bindSessionId(options.sessionId)
    bound = true
    if (input.isClosed()) {
      input.unbindSessionId()
      throw new AcpConnectionClosedError()
    }
  } else {
    host.beginSessionCreate()
  }
  try {
    return await setupAcpSession(
      initialized,
      options,
      (method, params, schema, onResponse) => {
        if (
          method === 'authenticate' &&
          typeof params === 'object' &&
          params !== null &&
          'methodId' in params &&
          typeof params.methodId === 'string'
        ) {
          return input.trackPending(
            host.authenticate(params.methodId).then((res) => {
              const parsed = schema.parse(res)
              onResponse?.(parsed)
              return parsed
            })
          )
        }
        const resumingId =
          (method === 'session/resume' || method === 'session/load') &&
          options.sessionId !== undefined
            ? options.sessionId
            : null
        const newlyTracked = resumingId !== null && !input.sessions.has(resumingId)
        if (resumingId) {
          input.sessions.add(resumingId)
        }
        const req = input.call(method, params, schema, onResponse)
        return resumingId
          ? req.catch((error: unknown) => {
              // Only drop teardown tracking if this call added it and the live server refused it.
              if (
                newlyTracked &&
                (error instanceof AcpAgentError || error instanceof AcpAuthRequiredError)
              ) {
                input.sessions.delete(resumingId)
              }
              throw error
            })
          : req
      },
      (started) => {
        const rejectStarted = (): void => {
          if (bound) {
            input.unbindSessionId()
            bound = false
          }
          if (input.sessions.add(started.sessionId)) {
            input.closeTrackedSession(started.sessionId)
          }
        }
        if (input.isClosed()) {
          rejectStarted()
          throw new AcpConnectionClosedError()
        }
        // If bind conflicts with another lease owning `started.sessionId`, throw without closing it.
        try {
          input.bindSessionId(started.sessionId)
        } catch (error) {
          input.sessions.delete(started.sessionId)
          throw error
        }
        bound = true
        if (input.isClosed()) {
          rejectStarted()
          throw new AcpConnectionClosedError()
        }
        try {
          input.received?.(started)
        } catch (error) {
          rejectStarted()
          throw error
        }
        if (input.isClosed()) {
          rejectStarted()
          throw new AcpConnectionClosedError()
        }
        // Only commit `started` after `received` accepts, so rejected resumes fall back cleanly to session/new.
        accepted = true
        input.onStarted(started)
      }
    )
  } catch (error) {
    if (!accepted && bound) {
      input.unbindSessionId()
    }
    throw error
  } finally {
    if (isNew) {
      host.endSessionCreate()
    }
  }
}
