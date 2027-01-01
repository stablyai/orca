// Pure Node HTTP client for WeCom Smart Bot CLI open APIs (`get_cli_config` + `/cli/*`).
import { createHash, randomBytes } from 'node:crypto'
import { errorMessage } from '#shared/errors/error-message'
import { isRecord } from '#shared/validation/record'
import { isValidWeComMethodPath, isValidWeComServiceName } from './wecom-open-api-schema'

export { listServiceMethods, type WeComMethodInfo } from './wecom-open-api-schema'
export { isValidWeComMethodPath, isValidWeComServiceName }

const BASE_URL = 'https://qyapi.weixin.qq.com'
const AUTH_PATH = '/cgi-bin/aibot/cli/get_cli_config'
const CLI_PREFIX = '/cli'
const DEFAULT_TIMEOUT_MS = 30_000
const TOKEN_LIFETIME_MS = 50 * 60 * 1000
const TOKEN_EARLY_EXPIRY_MS = 5 * 60 * 1000
const AUTH_FAILURE_COOLDOWN_MS = 30_000
const DISCOVERY_TTL_MS = 5 * 60 * 1000
const TOKEN_EXPIRED_CODES = new Set([853004, 853005])

export type WeComCredentialProvider = (
  botWid: string
) => Promise<{ botWid: string; secret: string } | null>

export type WeComOpenApiClientOptions = {
  getCredential: WeComCredentialProvider
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

export type WeComCallOptions = { signal?: AbortSignal }

export type WeComOpenApiClient = {
  call: (
    botWid: string,
    path: string,
    params?: unknown,
    opts?: WeComCallOptions
  ) => Promise<unknown>
  discover: (
    botWid: string,
    service?: string,
    opts?: { signal?: AbortSignal; refresh?: boolean }
  ) => Promise<unknown>
}

export class WeComOpenApiError extends Error {
  readonly errcode: number
  readonly errmsg: string

  constructor(errcode: number, errmsg: string) {
    super(`WeCom open API error ${errcode}: ${errmsg}`)
    this.name = 'WeComOpenApiError'
    this.errcode = errcode
    this.errmsg = errmsg
  }
}

type TokenEntry = {
  token?: string
  secretHash?: string
  expiresAtMs: number
  inflight?: Promise<string>
  failedUntilMs?: number
  lastError?: WeComOpenApiError
}

type DiscoveryEntry = {
  value?: unknown
  expiresAtMs: number
  inflight?: Promise<unknown>
}

/** Await a shared promise, rejecting only this caller when `signal` aborts. */
function withCallerSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(new WeComOpenApiError(-1, 'WeCom request aborted'))
  }
  const { promise: raced, resolve, reject } = Promise.withResolvers<T>()
  const onAbort = () => reject(new WeComOpenApiError(-1, 'WeCom request aborted'))
  signal.addEventListener('abort', onAbort, { once: true })
  promise.then(
    (value) => {
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    },
    (error: unknown) => {
      signal.removeEventListener('abort', onAbort)
      reject(error)
    }
  )
  return raced
}

export function computeWeComCliSignature(
  secret: string,
  botWid: string,
  timeSeconds: number,
  nonce: string
): string {
  return createHash('sha256')
    .update(`${secret}${botWid}${timeSeconds}${nonce}`, 'utf8')
    .digest('hex')
}

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function scrub(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[redacted]')
    }
  }
  return out
}

function errcodeOf(value: Record<string, unknown>): number | undefined {
  const raw = value.errcode ?? value.code
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw
  }
  if (typeof raw === 'string' && /^-?\d+$/.test(raw)) {
    return Number(raw)
  }
  return undefined
}

function errmsgOf(value: Record<string, unknown>): string {
  if (typeof value.errmsg === 'string' && value.errmsg) {
    return value.errmsg
  }
  if (typeof value.message === 'string' && value.message) {
    return value.message
  }
  return 'Unknown WeCom error'
}

function unwrapResultsJson(
  outer: Record<string, unknown>,
  secrets: readonly (string | undefined)[] = []
): unknown {
  if (outer.results_json === undefined) {
    return outer.result !== undefined
      ? typeof outer.result === 'string'
        ? safeJsonParse(outer.result)
        : outer.result
      : outer
  }
  const inner: unknown =
    typeof outer.results_json === 'string'
      ? safeJsonParse(scrub(outer.results_json, secrets))
      : outer.results_json
  if (isRecord(inner)) {
    const innerCode = errcodeOf(inner)
    if (isRecord(inner.error)) {
      const code = errcodeOf(inner.error) ?? -1
      if (code !== 0) {
        throw new WeComOpenApiError(code, scrub(errmsgOf(inner.error), secrets))
      }
    }
    if (innerCode !== undefined && innerCode !== 0) {
      throw new WeComOpenApiError(innerCode, scrub(errmsgOf(inner), secrets))
    }
    if (inner.result !== undefined) {
      return typeof inner.result === 'string' ? safeJsonParse(inner.result) : inner.result
    }
  }
  return inner
}

function parseResponseObject(text: string, status: number): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new WeComOpenApiError(status, `Non-JSON response from WeCom (HTTP ${status})`)
  }
  if (!isRecord(parsed)) {
    throw new WeComOpenApiError(status, 'Unexpected non-object response from WeCom')
  }
  return parsed
}

async function fetchWeComJson(
  fetchImpl: typeof fetch,
  timeoutMs: number,
  url: string,
  body: unknown,
  token: string | undefined,
  callerSignal: AbortSignal | undefined,
  secrets: readonly (string | undefined)[]
): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const { promise: abortPromise, reject: rejectOnAbort } = Promise.withResolvers<never>()
  const onControllerAbort = () => {
    const timedOut = !callerSignal?.aborted
    rejectOnAbort(
      new WeComOpenApiError(
        -1,
        timedOut ? `WeCom request timed out after ${timeoutMs}ms` : 'WeCom request aborted'
      )
    )
  }
  controller.signal.addEventListener('abort', onControllerAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onCallerAbort = () => controller.abort()
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort()
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  try {
    const fetchPromise = fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    // A late rejection from an aborted custom fetch must not become an unhandled rejection.
    void fetchPromise.catch(() => undefined)
    const response = await Promise.race([fetchPromise, abortPromise])
    const text = scrub(await response.text(), secrets)
    const parsed = parseResponseObject(text, response.status)
    if (response.ok === false && errcodeOf(parsed) === undefined) {
      throw new WeComOpenApiError(response.status, `WeCom HTTP ${response.status}`)
    }
    if (typeof parsed.errmsg === 'string') {
      parsed.errmsg = scrub(parsed.errmsg, secrets)
    }
    return parsed
  } catch (error) {
    if (error instanceof WeComOpenApiError) {
      throw error
    }
    if (callerSignal?.aborted) {
      throw new WeComOpenApiError(-1, 'WeCom request aborted')
    }
    throw new WeComOpenApiError(-1, scrub(errorMessage(error), secrets))
  } finally {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', onControllerAbort)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
}

export function createWeComOpenApiClient(options: WeComOpenApiClientOptions): WeComOpenApiClient {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const now = options.now ?? (() => Date.now())
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const tokens = new Map<string, TokenEntry>()
  const discoveries = new Map<string, DiscoveryEntry>()

  const fetchJson = (
    url: string,
    body: unknown,
    token: string | undefined,
    callerSignal: AbortSignal | undefined,
    secrets: readonly (string | undefined)[]
  ): Promise<Record<string, unknown>> =>
    fetchWeComJson(fetchImpl, timeoutMs, url, body, token, callerSignal, secrets)

  async function ensureToken(
    botWid: string,
    signal: AbortSignal | undefined,
    staleToken?: string
  ): Promise<{ token: string; secret: string }> {
    const cred = await options.getCredential(botWid)
    if (!cred || !cred.botWid || !cred.secret) {
      throw new WeComOpenApiError(
        853000,
        'WeCom bot credential is missing; reconnect the WeCom bot'
      )
    }
    const secretHash = sha256Hex(cred.secret)
    const state = tokens.get(botWid) ?? { expiresAtMs: 0 }
    tokens.set(botWid, state)
    if (
      staleToken !== undefined &&
      state.token &&
      state.token !== staleToken &&
      state.secretHash === secretHash &&
      state.expiresAtMs > now()
    ) {
      return { token: state.token, secret: cred.secret }
    }
    if (
      state.token &&
      state.secretHash === secretHash &&
      state.expiresAtMs > now() &&
      state.token !== staleToken
    ) {
      return { token: state.token, secret: cred.secret }
    }
    if (state.inflight) {
      const token = await withCallerSignal(state.inflight, signal)
      return { token, secret: cred.secret }
    }
    if (state.failedUntilMs && state.failedUntilMs > now() && state.lastError) {
      throw state.lastError
    }

    const request = (async () => {
      const startMs = now()
      const timeSeconds = Math.floor(startMs / 1000)
      const nonce = `cli_${startMs}_${randomBytes(4).toString('hex')}`
      const body = {
        bot_id: cred.botWid,
        time: timeSeconds,
        nonce,
        signature: computeWeComCliSignature(cred.secret, cred.botWid, timeSeconds, nonce),
        bind_source: 1
      }
      // Shared auth uses its own bounded timeout, not the first caller's signal.
      const json = await fetchJson(`${BASE_URL}${AUTH_PATH}`, body, undefined, undefined, [
        cred.secret
      ])
      const tokenValue = json.token
      const errcode = errcodeOf(json) ?? (typeof tokenValue === 'string' && tokenValue ? 0 : -1)
      if (errcode !== 0 || typeof tokenValue !== 'string' || !tokenValue) {
        throw new WeComOpenApiError(errcode || 853000, errmsgOf(json))
      }
      const expiresInSec = typeof json.expires_in === 'number' ? json.expires_in : undefined
      const ttlMs = expiresInSec
        ? Math.max(60, expiresInSec - 60) * 1000
        : TOKEN_LIFETIME_MS - TOKEN_EARLY_EXPIRY_MS
      state.token = tokenValue
      state.secretHash = secretHash
      state.expiresAtMs = now() + ttlMs
      state.failedUntilMs = undefined
      state.lastError = undefined
      return tokenValue
    })()

    state.inflight = request
    try {
      const token = await request
      return { token, secret: cred.secret }
    } catch (error) {
      const apiError =
        error instanceof WeComOpenApiError ? error : new WeComOpenApiError(-1, String(error))
      // Caller-driven or post-failure cancellations must not poison shared auth cooldown.
      const isAbort =
        apiError.message === 'WeCom request aborted' ||
        (error instanceof Error && error.name === 'AbortError')
      if (!isAbort) {
        state.failedUntilMs = now() + AUTH_FAILURE_COOLDOWN_MS
        state.lastError = apiError
      }
      throw apiError
    } finally {
      if (state.inflight === request) {
        state.inflight = undefined
      }
    }
  }

  function invalidateToken(botWid: string, token: string): void {
    const state = tokens.get(botWid)
    if (state?.token === token) {
      state.token = undefined
      state.expiresAtMs = 0
    }
  }

  async function postEnvelope(
    botWid: string,
    path: string,
    query: Record<string, string> | undefined,
    params: unknown,
    signal: AbortSignal | undefined
  ): Promise<unknown> {
    if (!isValidWeComMethodPath(path)) {
      throw new WeComOpenApiError(400, 'Invalid WeCom API path')
    }
    const querySuffix = query ? `?${new URLSearchParams(query).toString()}` : ''
    const url = `${BASE_URL}${CLI_PREFIX}${path}${querySuffix}`
    let staleToken: string | undefined

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { token, secret } = await ensureToken(botWid, signal, staleToken)
      const outer = await fetchJson(url, { payload: JSON.stringify(params ?? {}) }, token, signal, [
        secret,
        token
      ])
      const outerCode = errcodeOf(outer) ?? 0
      if (outerCode !== 0) {
        if (TOKEN_EXPIRED_CODES.has(outerCode) && attempt === 0) {
          invalidateToken(botWid, token)
          staleToken = token
          continue
        }
        throw new WeComOpenApiError(outerCode, scrub(errmsgOf(outer), [secret, token]))
      }
      try {
        return unwrapResultsJson(outer, [secret, token])
      } catch (error) {
        if (
          error instanceof WeComOpenApiError &&
          TOKEN_EXPIRED_CODES.has(error.errcode) &&
          attempt === 0
        ) {
          invalidateToken(botWid, token)
          staleToken = token
          continue
        }
        throw error
      }
    }
    throw new WeComOpenApiError(853004, 'WeCom token refresh failed')
  }

  async function call(
    botWid: string,
    path: string,
    params?: unknown,
    opts?: WeComCallOptions
  ): Promise<unknown> {
    return postEnvelope(botWid, path, undefined, params ?? {}, opts?.signal)
  }

  async function discover(
    botWid: string,
    service?: string,
    opts?: { signal?: AbortSignal; refresh?: boolean }
  ): Promise<unknown> {
    if (service !== undefined && !isValidWeComServiceName(service)) {
      throw new WeComOpenApiError(400, `Invalid WeCom service name: ${service}`)
    }
    const key = `${botWid}\0${service ?? ''}`
    const entry = discoveries.get(key) ?? { expiresAtMs: 0 }
    discoveries.set(key, entry)
    if (!opts?.refresh && entry.value !== undefined && entry.expiresAtMs > now()) {
      return entry.value
    }
    if (!opts?.refresh && entry.inflight) {
      return withCallerSignal(entry.inflight, opts?.signal)
    }
    const pending = postEnvelope(
      botWid,
      '/service/discovery',
      service !== undefined ? { service } : undefined,
      service !== undefined ? { service } : {},
      undefined
    )
      .then((value) => {
        if (entry.inflight === pending) {
          entry.value = value
          entry.expiresAtMs = now() + DISCOVERY_TTL_MS
        }
        return value
      })
      .finally(() => {
        if (entry.inflight === pending) {
          entry.inflight = undefined
        }
      })
    entry.inflight = pending
    return withCallerSignal(pending, opts?.signal)
  }

  return { call, discover }
}
