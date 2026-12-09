import { join, win32 } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isCodexAuthError } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import { readCodexStateDbBackfillPendingStateOffMain } from '../../../codex/history/index/codex-state-db-off-main'
import {
  hasCodexStateDbBackfillRecoveryGivenUp,
  startCodexStateDbBackfillRecoveryInBackground
} from '../../../codex/history/index/codex-state-db-backfill-recovery'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  fetchBackendUsage,
  supplementBackendMetadata,
  tryReadSystemDefaultCodexViaRpc
} from './codex-app-server-spawn'
import { readCodexBackendOnlyUsage } from './codex-backend-only-usage'
import { classifyCodexApiKeyUsageRejection } from './codex-api-key-usage-rejection'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { codexUnavailable, stoppedWslHomeRefusal } from './codex-rate-limit-unavailable'
import { resolveManagedCodexAuthFallback } from './codex-rpc-proxy-env'
import { getCodexHomePath, readCodexBackendFile } from './codex-backend-auth'
import { fetchCodexRateLimitsViaBackend } from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'

const CONFIG_TIMEOUT_MS = 1_500
const MAX_CONFIG_BYTES = 256 * 1024
const WSL_FIRST_HTTP_TIMEOUT_MS = 3_000
const WSL_HTTP_RETRY_DELAY_MS = 30 * 60_000
const wslHttpBackoff = new BoundedMap<string, { until: number; result: ProviderRateLimits | null }>(
  { maxEntries: 128 }
)

async function configNeedsRpc(path: string, signal: AbortSignal): Promise<boolean> {
  try {
    const text = await readCodexBackendFile(path, signal, async (file) => {
      const { buffer } = await readNodeFileWithinLimit(file, MAX_CONFIG_BYTES, {
        regularFileOnly: true
      })
      return buffer.toString('utf8')
    })
    const config = parseToml(text.replace(/^\uFEFF/, ''), {
      maxDepth: 32,
      unsafeKeyBehaviour: 'drop'
    })
    const url = config.chatgpt_base_url
    return (
      config.profile !== undefined ||
      (url !== undefined &&
        url !== 'https://chatgpt.com/backend-api/' &&
        url !== 'https://chatgpt.com/backend-api')
    )
  } catch (error) {
    // An unreadable configuration cannot confirm the direct endpoint.
    return !(
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    )
  }
}

async function codexUsageConfigNeedsRpc(options?: CodexRateLimitFetchOptions): Promise<boolean> {
  const home = getCodexHomePath(options?.codexHomePath)
  const wsl = parseWslUncPath(home)
  const systemFiles = ['config.toml', 'requirements.toml']
  const systemPaths = wsl
    ? [...systemFiles, 'managed_config.toml'].map((file) =>
        toWindowsWslUncPath(`/etc/codex/${file}`, wsl.distro)
      )
    : process.platform === 'win32'
      ? systemFiles.map((file) =>
          win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'OpenAI', 'Codex', file)
        )
      : [...systemFiles, 'managed_config.toml'].map((file) => join('/etc/codex', file))
  const signal = abortSignalWithTimeout(options?.signal, CONFIG_TIMEOUT_MS)
  const overrides = await Promise.all(
    [join(home, 'config.toml'), ...systemPaths].map((path) => configNeedsRpc(path, signal))
  )
  return overrides.some(Boolean)
}

async function tryWslBackendUsage(
  options: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits | null> {
  const key = resolveCodexHomeProcessLockKey(options.codexHomePath)
  const held = wslHttpBackoff.get(key)
  if (held && held.until > Date.now()) {
    return held.result
  }
  const result = await fetchBackendUsage(options, (request, fetchOptions) => {
    const signal = abortSignalWithTimeout(fetchOptions?.signal, WSL_FIRST_HTTP_TIMEOUT_MS)
    return waitForPromiseWithSignal(
      fetchCodexRateLimitsViaBackend(request, { ...fetchOptions, signal }),
      signal
    )
  })
  if (!options.signal?.aborted) {
    if (result?.status === 'ok') {
      wslHttpBackoff.delete(key)
    } else {
      const until = Math.max(
        Date.now() + WSL_HTTP_RETRY_DELAY_MS,
        result?.usageMetadata?.retryAtMs ?? 0
      )
      wslHttpBackoff.set(key, { until, result })
    }
  }
  return result
}

export async function readCodexUsageForRoute(
  fetchViaRpc: (options?: CodexRateLimitFetchOptions) => Promise<ProviderRateLimits>,
  options: CodexRateLimitFetchOptions | undefined,
  isWslHome: boolean,
  wslSignal: AbortSignal | undefined
): Promise<ProviderRateLimits> {
  const rpcFirst =
    (isWslHome || options?.backendUsageOnly) && (await codexUsageConfigNeedsRpc(options))
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (options?.backendUsageOnly) {
    const rpcResult = rpcFirst
      ? await tryReadSystemDefaultCodexViaRpc(options, fetchViaRpc, supplementBackendMetadata)
      : null
    return (
      rpcResult ??
      (await fetchBackendUsage(options, readCodexBackendOnlyUsage)) ??
      codexUnavailable('Codex usage is unavailable', 'error')
    )
  }
  if (!wslSignal || rpcFirst) {
    return readCodexUsageViaAppServer(fetchViaRpc, options, isWslHome)
  }

  const wslOptions = { ...options, signal: wslSignal }
  let wslBackendResult: ProviderRateLimits | null = null
  try {
    const refusal =
      options?.codexHomePath &&
      (await waitForPromiseWithSignal(stoppedWslHomeRefusal(options.codexHomePath), wslSignal))
    if (refusal) {
      return refusal
    }
    wslBackendResult = await waitForPromiseWithSignal(tryWslBackendUsage(wslOptions), wslSignal)
    if (wslBackendResult?.status === 'ok') {
      return wslBackendResult
    }
    // Cancellation leaves the child cleanup under the home lock while the caller gets its answer.
    return await waitForPromiseWithSignal(
      readCodexUsageViaAppServer(fetchViaRpc, wslOptions, true, wslBackendResult),
      wslSignal
    )
  } catch (error) {
    if (!wslSignal.aborted) {
      throw error
    }
    return options?.signal?.aborted
      ? abortedCodexRateLimitResult()
      : (wslBackendResult ?? codexUnavailable('Codex usage check timed out', 'error'))
  }
}

async function readCodexUsageViaAppServer(
  fetchViaRpc: (options?: CodexRateLimitFetchOptions) => Promise<ProviderRateLimits>,
  options: CodexRateLimitFetchOptions | undefined,
  isWslHome: boolean,
  wslBackendResult?: ProviderRateLimits | null
): Promise<ProviderRateLimits> {
  // On the SQLite reader worker: over UNC a sync open stalls main while 9P is busy.
  const home = options?.codexHomePath
  const backfillPending = home && (await readCodexStateDbBackfillPendingStateOffMain(home))
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (home && backfillPending === 'pending') {
    void startCodexStateDbBackfillRecoveryInBackground(home)
    // HTTP usage never opens the state DB, so it cannot contend with the backfill (#15741).
    const backendResult =
      wslBackendResult === undefined ? await fetchBackendUsage(options) : wslBackendResult
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (backendResult) {
      return backendResult
    }
    return codexUnavailable(
      hasCodexStateDbBackfillRecoveryGivenUp(home)
        ? `Codex could not rebuild its session index in ${home}; restart Orca to retry (a codex wrapper that sets CODEX_HOME can cause this)`
        : 'Codex is rebuilding its session index; usage will refresh when recovery finishes',
      'error'
    )
  }

  let rpcFailure: ProviderRateLimits
  try {
    const rpcResult = await withCodexHomeProcessLock(
      resolveCodexHomeProcessLockKey(options?.codexHomePath),
      () => fetchViaRpc(options)
    )
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (
      wslBackendResult !== undefined &&
      (rpcResult.status === 'ok' || rpcResult.status === 'unavailable')
    ) {
      return rpcResult.status === 'ok' ? rpcResult : (wslBackendResult ?? rpcResult)
    }
    if (rpcResult.status === 'ok' || (rpcResult.status === 'unavailable' && !isWslHome)) {
      const supplemented = await supplementBackendMetadata(rpcResult, options)
      return options?.signal?.aborted ? abortedCodexRateLimitResult() : supplemented
    }
    if (isCodexAuthError(rpcResult.error)) {
      const rejection = await classifyCodexApiKeyUsageRejection(rpcResult, options)
      if (options?.signal?.aborted) {
        return abortedCodexRateLimitResult()
      }
      if (
        wslBackendResult !== undefined &&
        rejection.usageMetadata?.failureKind !== 'usage-unavailable'
      ) {
        return wslBackendResult ?? rejection
      }
      return await resolveManagedCodexAuthFallback(
        rejection,
        isWslHome,
        options?.codexHomePath,
        options?.signal,
        () => fetchBackendUsage(options)
      )
    }
    rpcFailure = rpcResult
  } catch (error) {
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    rpcFailure = codexUnavailable(
      error instanceof Error && error.message ? error.message : 'RPC failed',
      'error'
    )
  }

  // Interactive Codex keystrokes can accept startup dialogs, including updates; read HTTP usage instead (#17415).
  const backendResult =
    wslBackendResult === undefined ? await fetchBackendUsage(options) : wslBackendResult
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return backendResult ?? rpcFailure
}
