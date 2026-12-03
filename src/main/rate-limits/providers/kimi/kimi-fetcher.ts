import { readFile } from 'node:fs/promises'
import { parse as parseToml } from 'smol-toml'
import { identifyQuotaReading, quotaReadingMatches } from '../../rate-limit-reading-identity'
import { join, win32 as pathWin32 } from 'node:path'
import { getMainHttpClient } from '../../../network/http-client'
import type {
  ProviderRateLimits,
  UsageRateLimitMetadata
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getHostKimiHome, type KimiHomeResolution } from '../../../kimi/kimi-runtime-home'
import { resolveKimiCodeRuntimeAuth } from '../../../kimi/kimi-code-runtime-auth'
import {
  createAuthFilesystemOperation,
  type SharedAuthFilesystemOperation
} from '../auth-filesystem-operation'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { mapKimiUsageResponse } from './kimi-usage-mapping'

const API_TIMEOUT_MS = 10_000
const CREDENTIALS_READ_TIMEOUT_MS = 5_000

function kimiHomePath(kimiHome: string, ...segments: string[]): string {
  // WSL homes arrive as `\\wsl.localhost\<distro>\...`, which only win32 join keeps intact.
  return parseWslUncPath(kimiHome)
    ? pathWin32.join(kimiHome, ...segments)
    : join(kimiHome, ...segments)
}

type KimiCredentials = {
  access_token?: string
  expires_at?: number
}

type TextReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string }
  | { status: 'ok'; raw: string }

type CredentialsReadResult =
  | Exclude<TextReadResult, { status: 'ok' }>
  | { status: 'ok'; credentials: KimiCredentials; usageUrl: string; config: string | null }

function parseCredentials(value: unknown): KimiCredentials | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const credentials: KimiCredentials = {}
  if ('access_token' in value && typeof value.access_token === 'string') {
    credentials.access_token = value.access_token
  }
  if ('expires_at' in value && typeof value.expires_at === 'number') {
    credentials.expires_at = value.expires_at
  }
  return credentials
}

const textReadByPath = new Map<string, SharedAuthFilesystemOperation<TextReadResult>>()

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function readErrorMessage(err: unknown): string {
  // Timeout rejection may expose message without an Error prototype.
  const message = (err as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : 'Unable to read Kimi credentials'
}

function getTextRead(path: string): SharedAuthFilesystemOperation<TextReadResult> {
  const existing = textReadByPath.get(path)
  if (existing) {
    return existing
  }
  // Share UNC reads until native settlement; aborting a waiter does not cancel issued I/O.
  const read = createAuthFilesystemOperation(path, async (): Promise<TextReadResult> => {
    try {
      return { status: 'ok', raw: await readFile(path, 'utf-8') }
    } catch (err) {
      return isMissingPathError(err)
        ? { status: 'missing' }
        : { status: 'error', error: readErrorMessage(err) }
    }
  })
  textReadByPath.set(path, read)
  const clearRead = (): void => {
    if (textReadByPath.get(path) === read) {
      textReadByPath.delete(path)
    }
  }
  void read.result.then(clearRead, clearRead)
  return read
}

async function readCredentials(
  kimiHome: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<CredentialsReadResult> {
  // Bound both stopped-distro UNC reads so one WSL account cannot stall the poll cycle.
  const signal = AbortSignal.timeout(CREDENTIALS_READ_TIMEOUT_MS)
  try {
    const config = await getTextRead(kimiHomePath(kimiHome, 'config.toml')).wait(signal)
    const auth = resolveKimiCodeRuntimeAuth(config.status === 'ok' ? config.raw : '', env)
    const credentialsPath = kimiHomePath(kimiHome, 'credentials', `${auth.tokenName}.json`)
    const file = await getTextRead(credentialsPath).wait(signal)
    if (file.status !== 'ok') {
      return file
    }
    const credentials = parseCredentials(JSON.parse(file.raw))
    return credentials
      ? {
          status: 'ok',
          credentials,
          usageUrl: auth.usageUrl,
          config: config.status === 'ok' ? config.raw : null
        }
      : { status: 'error', error: 'Kimi credentials file is invalid' }
  } catch (err) {
    return { status: 'error', error: readErrorMessage(err) }
  }
}

export async function kimiQuotaReadingMatches(
  home: string,
  env: NodeJS.ProcessEnv,
  model: string | undefined,
  reading: ProviderRateLimits
): Promise<boolean> {
  if (
    env.KIMI_API_KEY ||
    env.KIMI_CODE_API_KEY ||
    env.KIMI_MODEL_NAME ||
    env.KIMI_CODE_MODEL ||
    env.KIMI_CODE_CONFIG_FILE
  ) {
    return false
  }
  const current = await readCredentials(home, env)
  if (
    current.status !== 'ok' ||
    !current.credentials.access_token ||
    !isAccessTokenFresh(current.credentials)
  ) {
    return false
  }
  const config = current.config ? parseToml(current.config) : {}
  const selected = model ?? config.default_model
  if (typeof selected !== 'string') {
    return false
  }
  const models = config.models
  const entry =
    models && typeof models === 'object' && !Array.isArray(models) && !(models instanceof Date)
      ? models[selected]
      : undefined
  const provider =
    entry && typeof entry === 'object' && 'provider' in entry ? entry.provider : undefined
  const managed =
    provider !== undefined ? provider === 'managed:kimi-code' : selected.startsWith('kimi-code/')
  return (
    managed &&
    quotaReadingMatches(
      reading,
      JSON.stringify([current.usageUrl, current.credentials.access_token])
    )
  )
}

function isAccessTokenFresh(creds: KimiCredentials): boolean {
  return (
    typeof creds.access_token === 'string' &&
    creds.access_token.length > 0 &&
    typeof creds.expires_at === 'number' &&
    // Leave expiry skew for requests in flight; the CLI refreshes on next use.
    creds.expires_at - Math.floor(Date.now() / 1000) > 5
  )
}

// A bare "operation was aborted due to timeout" hides which machine stalled.
function readErrorContext(home: KimiHomeResolution, error: string): string {
  return home.runtime === 'wsl' ? `${error} (WSL ${home.wslDistro ?? 'default distro'})` : error
}

function expiredSessionMessage(home: KimiHomeResolution): string {
  const where =
    home.runtime === 'wsl'
      ? `inside WSL (${home.wslDistro ?? 'default distro'})`
      : 'on the computer running Orca'
  return `Kimi session expired — run kimi ${where}, then retry usage.`
}

function result(
  status: ProviderRateLimits['status'],
  error: string | null,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    provider: 'kimi',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...(usageMetadata ? { usageMetadata } : {})
  }
}

/** Read usage from host/WSL credentials selected by home (#12370); config chooses credential slot and usage URL.
 * The CLI owns rotating refresh tokens: never refresh/write its file or invalidate a live session.
 * Use GET /usages, never the completion endpoint. */
export async function fetchKimiRateLimits(options?: {
  home?: KimiHomeResolution
}): Promise<ProviderRateLimits> {
  const home: KimiHomeResolution = options?.home ?? {
    runtime: 'host',
    wslDistro: null,
    path: getHostKimiHome()
  }
  if (home.path === null) {
    return result('error', `WSL Kimi home unavailable for ${home.wslDistro ?? 'default distro'}`)
  }
  const readResult = await readCredentials(home.path)
  if (readResult.status === 'missing') {
    return result('unavailable', 'Not signed in to Kimi Code')
  }
  if (readResult.status === 'error') {
    return result('error', readErrorContext(home, readResult.error))
  }
  const creds = readResult.credentials
  if (typeof creds.access_token !== 'string' || creds.access_token.length === 0) {
    return result('error', 'Kimi credentials file is missing an access token')
  }
  if (!isAccessTokenFresh(creds)) {
    // Let Kimi refresh on next use; transient error preserves the last good usage snapshot.
    return result('error', expiredSessionMessage(home), {
      failureKind: 'delegated-refresh-required',
      source: 'oauth'
    })
  }

  try {
    const res = await getMainHttpClient().fetch(readResult.usageUrl, {
      // Match CLI fetchManagedUsage headers; this token-authenticated endpoint needs no custom User-Agent.
      headers: { Authorization: `Bearer ${creds.access_token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    })
    if (res.status === 401 || res.status === 403) {
      return result('error', `Kimi usage request unauthorized (HTTP ${res.status})`)
    }
    if (!res.ok) {
      return result('error', `Kimi usage request failed (HTTP ${res.status})`)
    }
    const data: unknown = await res.json()
    return identifyQuotaReading(
      mapKimiUsageResponse(typeof data === 'object' && data !== null ? data : {}),
      JSON.stringify([readResult.usageUrl, creds.access_token])
    )
  } catch (err) {
    return result('error', err instanceof Error ? err.message : 'Kimi usage request failed', {
      failureKind: classifyThrownUsageRequestError(err)
    })
  }
}
