import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { getMainHttpClient } from '../../../network/http-client'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { parseDevinUsageResponse } from './devin-usage-response'

const STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus'
const CLI_VERSION = '3000.11.3'

function credentialsPath(managedDataHome: string | undefined): string {
  if (managedDataHome) {
    return join(managedDataHome, 'devin', 'credentials.toml')
  }
  const dataHome =
    process.platform === 'win32'
      ? resolveAbsoluteDirOverride(process.env.APPDATA, join(homedir(), 'AppData', 'Roaming'))
      : resolveAbsoluteDirOverride(process.env.XDG_DATA_HOME, join(homedir(), '.local', 'share'))
  const cliHome = resolveAbsoluteDirOverride(process.env.DEVIN_HOME, join(dataHome, 'devin', 'cli'))
  return join(dirname(cliHome), 'credentials.toml')
}

async function readCredentials(path: string) {
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    return parse((await readLocalFileBounded(handle, 64 * 1024, stats.size)).toString('utf8'))
  } finally {
    await handle.close()
  }
}

function unavailable(
  error: string,
  failureKind: UsageRateLimitFailureKind,
  retryAtMs?: number
): ProviderRateLimits {
  return {
    provider: 'devin',
    session: null,
    weekly: null,
    status: 'unavailable',
    updatedAt: Date.now(),
    error,
    usageMetadata: { source: 'cli', failureKind, retryAtMs }
  }
}

export async function fetchDevinRateLimits(
  signal: AbortSignal,
  accountId: string | null
): Promise<ProviderRateLimits> {
  if (signal.aborted) {
    return unavailable('Devin usage refresh was cancelled.', 'network')
  }
  let origin: string
  let apiKey: string
  const signedOut = () =>
    unavailable('No Devin CLI credentials for this account.', 'missing-credentials')
  try {
    const managedDataHome =
      accountId === null
        ? undefined
        : getManagedDataAccountService().environmentForAccount('devin', accountId).XDG_DATA_HOME
    if (accountId !== null && !managedDataHome) {
      return signedOut()
    }
    // A native Windows CLI may still use Roaming, regardless of the managed XDG override.
    if (managedDataHome && process.platform === 'win32') {
      return unavailable(
        'Managed Devin quota is unavailable on native Windows.',
        'usage-unavailable'
      )
    }
    const { windsurf_api_key, api_server_url } = await readCredentials(
      credentialsPath(managedDataHome)
    )
    apiKey =
      typeof windsurf_api_key === 'string' ? windsurf_api_key.trim().replace(/^Bearer\s+/i, '') : ''
    if (!apiKey || !/^[!-~]+$/.test(apiKey)) {
      return signedOut()
    }
    if (api_server_url !== undefined && typeof api_server_url !== 'string') {
      throw new Error('Invalid Devin API origin')
    }
    const url = new URL(api_server_url?.trim() || 'https://server.codeium.com')
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Invalid Devin API origin')
    }
    origin = url.origin
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? signedOut()
      : unavailable('Devin CLI credentials could not be read.', 'parse')
  }

  try {
    const response = await getMainHttpClient().fetch(`${origin}${STATUS_PATH}`, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' },
      body: JSON.stringify({
        metadata: {
          apiKey,
          ideName: 'devin-cli',
          ideType: 'chisel',
          extensionName: 'chisel',
          ideVersion: CLI_VERSION,
          extensionVersion: CLI_VERSION,
          locale: 'en',
          os: process.platform === 'win32' ? 'windows' : process.platform
        }
      }),
      signal: abortSignalWithTimeout(signal, 8_000)
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      if (response.status === 429) {
        const delay = parseUsageRetryAfterMs(response.headers.get('retry-after'))
        return unavailable(
          'Devin usage requests are rate limited.',
          'rate-limited',
          delay == null ? undefined : Date.now() + delay
        )
      }
      return unavailable(
        `Devin usage request failed (HTTP ${response.status}).`,
        response.status === 401 ? 'stale-token' : 'server'
      )
    }
    const usage = parseDevinUsageResponse(
      await readFetchResponseJsonWithinLimit<unknown>(response, 2 * 1024 * 1024).catch(() => null)
    )
    if (!usage) {
      return unavailable('Devin returned an unrecognized usage response.', 'parse')
    }
    if (!usage.session && !usage.weekly) {
      return {
        ...unavailable('Devin did not report quota for this account.', 'usage-unavailable'),
        planType: usage.planType
      }
    }
    return {
      ...usage,
      provider: 'devin',
      status: 'ok',
      updatedAt: Date.now(),
      error: null,
      usageMetadata: { source: 'cli' }
    }
  } catch {
    return unavailable('Devin usage request failed.', 'network')
  }
}
