import { Agent } from 'node:https'
import { defaultHttpInstance, registerApp } from '@larksuiteoapi/node-sdk'
import { mergeSystemCa } from './feishu-system-ca'

export type FeishuQrRegisterOptions = Parameters<typeof registerApp>[0]
export type FeishuQrRegisterResult = Awaited<ReturnType<typeof registerApp>>
export type FeishuQrRegister = typeof registerApp

const REQUEST_TIMEOUT_MS = 20_000
const MAX_CONTENT_LENGTH = 1024 * 1024
const FALLBACK_DEADLINE_MS = 15 * 60_000
const DEADLINE_SLACK_MS = 60_000
const MIN_DEADLINE_MS = 60_000
const MAX_DEADLINE_MS = 30 * 60_000

type HttpDefaults = Pick<
  typeof defaultHttpInstance.defaults,
  'httpsAgent' | 'timeout' | 'maxRedirects' | 'maxContentLength'
>

let active = 0
let previous: HttpDefaults | null = null

/**
 * `registerApp` posts through the SDK's process-wide `defaultHttpInstance`, whose
 * defaults are shared, not QR-only: any request using that instance during the
 * lease sees these CAs and limits, and instances created from it may inherit
 * them. The hard deadline below bounds how long the lease can last; Orca's
 * normal transport uses its own instance and is unaffected.
 */
function acquireRegistrationDefaults(): () => void {
  if (active === 0) {
    previous = {
      httpsAgent: defaultHttpInstance.defaults.httpsAgent,
      timeout: defaultHttpInstance.defaults.timeout,
      maxRedirects: defaultHttpInstance.defaults.maxRedirects,
      maxContentLength: defaultHttpInstance.defaults.maxContentLength
    }
    defaultHttpInstance.defaults.timeout = REQUEST_TIMEOUT_MS
    defaultHttpInstance.defaults.maxRedirects = 0
    defaultHttpInstance.defaults.maxContentLength = MAX_CONTENT_LENGTH
    const { ca } = mergeSystemCa()
    if (ca.length > 0) {
      defaultHttpInstance.defaults.httpsAgent = new Agent({ ca, keepAlive: true })
    }
  }
  active += 1
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    active -= 1
    if (active === 0 && previous) {
      defaultHttpInstance.defaults.httpsAgent = previous.httpsAgent
      defaultHttpInstance.defaults.timeout = previous.timeout
      defaultHttpInstance.defaults.maxRedirects = previous.maxRedirects
      defaultHttpInstance.defaults.maxContentLength = previous.maxContentLength
      previous = null
    }
  }
}

/** The SDK has no deadline of its own; a cancelled run must not hold the lease. */
function deadlineMs(expireIn: unknown): number | null {
  if (typeof expireIn !== 'number' || !Number.isFinite(expireIn) || expireIn <= 0) {
    return null
  }
  return Math.min(Math.max(expireIn * 1000 + DEADLINE_SLACK_MS, MIN_DEADLINE_MS), MAX_DEADLINE_MS)
}

function expiredRegistration(): { code: 'expired_token'; description: string } {
  return { code: 'expired_token', description: 'The Feishu registration deadline passed' }
}

function abortError(reason: unknown): unknown {
  if (reason !== undefined) {
    return reason
  }
  const error = new Error('The Feishu registration was aborted')
  error.name = 'AbortError'
  return error
}

export const registerFeishuApp: FeishuQrRegister = async (options) => {
  const signal = options.signal
  signal?.throwIfAborted()
  const release = acquireRegistrationDefaults()

  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  let rejectDeadline: (reason: unknown) => void = () => {}
  const deadline = new Promise<never>((_, reject) => {
    rejectDeadline = reject
  })
  let settled = false

  const armDeadline = (ms: number): void => {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer)
    }
    deadlineTimer = setTimeout(() => {
      deadlineTimer = null
      rejectDeadline(expiredRegistration())
    }, ms)
  }
  armDeadline(FALLBACK_DEADLINE_MS)

  const onAbort = (): void => {
    rejectDeadline(abortError(signal?.reason))
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  const withDeadline: FeishuQrRegisterOptions = {
    ...options,
    onQRCodeReady: (info) => {
      if (settled) {
        return
      }
      const next = deadlineMs(info?.expireIn)
      if (next !== null) {
        armDeadline(next)
      }
      options.onQRCodeReady(info)
    }
  }

  try {
    // The losing promise is ignored; its eventual rejection is already handled by race().
    return await Promise.race([registerApp(withDeadline), deadline])
  } finally {
    settled = true
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer)
      deadlineTimer = null
    }
    signal?.removeEventListener('abort', onAbort)
    release()
  }
}
