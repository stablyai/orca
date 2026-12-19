import { randomUUID } from 'node:crypto'

const CLAUDE_SIGN_IN_CANCELLED_MESSAGE = 'Claude sign-in was cancelled.'
export const CLAUDE_SIGN_IN_LINK_REQUEST_ID_REQUIRED_MESSAGE =
  'A sign-in link request ID is required when copying the link.'

export function normalizeSignInRequestId(requestId: unknown): string | undefined {
  if (typeof requestId !== 'string') {
    return undefined
  }
  const trimmed = requestId.trim()
  return trimmed || undefined
}

type PendingLoginAttempt = {
  readonly key: string
  readonly requestId: string | undefined
  cancelled: boolean
  loginFinished: boolean
  cancelProcess: (() => boolean) | null
  readonly link: PromiseWithResolvers<string | null> | null
}

export type PendingClaudeLoginHandle = {
  readonly requestId: string | undefined
  setCancelProcess: (cancel: (() => boolean) | null) => void
  deliverLink: (link: string) => void
  runQueued: <T>(operation: () => Promise<T>) => Promise<T>
  runLogin: (login: () => Promise<void>) => Promise<void>
}

/** Tracks queued and running local Claude sign-ins so links and cancellation stay bound to one attempt. */
export class PendingClaudeLoginTracker {
  private readonly attempts = new Map<string, PendingLoginAttempt>()

  begin(
    options: {
      copyLink: boolean
      requestId?: unknown
      requireRequestId?: boolean
    },
    onSupersede?: () => void
  ): PendingClaudeLoginHandle {
    const requestId = normalizeSignInRequestId(options.requestId)
    if (options.requireRequestId && !requestId) {
      throw new Error(CLAUDE_SIGN_IN_LINK_REQUEST_ID_REQUIRED_MESSAGE)
    }
    onSupersede?.()
    const attempt: PendingLoginAttempt = {
      key: randomUUID(),
      requestId,
      cancelled: false,
      loginFinished: false,
      cancelProcess: null,
      link: options.copyLink ? Promise.withResolvers<string | null>() : null
    }
    this.attempts.set(attempt.key, attempt)
    const release = (): void => {
      attempt.cancelProcess = null
      attempt.link?.resolve(null)
      this.attempts.delete(attempt.key)
    }
    const throwIfCancelled = (): void => {
      if (attempt.cancelled) {
        throw new Error(CLAUDE_SIGN_IN_CANCELLED_MESSAGE)
      }
    }
    return {
      requestId,
      setCancelProcess: (cancel) => {
        if (attempt.loginFinished) {
          return
        }
        attempt.cancelProcess = cancel
        if (cancel && attempt.cancelled) {
          cancel()
        }
      },
      deliverLink: (link) => {
        if (!attempt.cancelled && !attempt.loginFinished) {
          attempt.link?.resolve(link)
        }
      },
      runQueued: async <T>(operation: () => Promise<T>): Promise<T> => {
        try {
          throwIfCancelled()
          return await operation()
        } finally {
          release()
        }
      },
      runLogin: async (login: () => Promise<void>): Promise<void> => {
        throwIfCancelled()
        try {
          await login()
        } finally {
          attempt.loginFinished = true
          release()
        }
      }
    }
  }

  waitForLink(requestId?: unknown): Promise<string | null> {
    if (requestId !== undefined) {
      const normalized = normalizeSignInRequestId(requestId)
      if (!normalized) {
        return Promise.resolve(null)
      }
      const attempt = this.findMatchingAttempt(normalized, true)
      return attempt?.link ? attempt.link.promise : Promise.resolve(null)
    }
    const attempt = this.findMatchingAttempt(undefined, true)
    return attempt?.link ? attempt.link.promise : Promise.resolve(null)
  }

  cancel(requestId?: unknown): boolean {
    if (requestId !== undefined) {
      const normalized = normalizeSignInRequestId(requestId)
      if (!normalized) {
        return false
      }
      const attempt = this.findMatchingAttempt(normalized, false)
      return attempt ? this.cancelAttempt(attempt) : false
    }
    let cancelledAny = false
    for (const attempt of this.attempts.values()) {
      if (this.cancelAttempt(attempt)) {
        cancelledAny = true
      }
    }
    return cancelledAny
  }

  private findMatchingAttempt(
    requestId: string | undefined,
    requireLink: boolean
  ): PendingLoginAttempt | undefined {
    for (const attempt of this.attempts.values()) {
      if (attempt.cancelled || attempt.loginFinished) {
        continue
      }
      if (requireLink && !attempt.link) {
        continue
      }
      if (attempt.requestId === requestId) {
        return attempt
      }
    }
    return undefined
  }

  private cancelAttempt(attempt: PendingLoginAttempt): boolean {
    if (attempt.cancelled || attempt.loginFinished) {
      return false
    }
    attempt.cancelled = true
    attempt.link?.resolve(null)
    this.attempts.delete(attempt.key)
    attempt.cancelProcess?.()
    return true
  }
}
