import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { withUsageReadingAccount } from '../usage-reading-account'
import { isCodexAuthError } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import { readCodexStateDbBackfillPendingStateOffMain } from '../../../codex/history/index/codex-state-db-off-main'
import {
  hasCodexStateDbBackfillRecoveryGivenUp,
  startCodexStateDbBackfillRecoveryInBackground
} from '../../../codex/history/index/codex-state-db-backfill-recovery'
import { getMainHttpClient } from '../../../network/http-client'
import { probeCodexAuthPresence } from './codex-auth-presence'
import { isCodexAuthFreshForAppServer } from './codex-backend-auth'
import { classifyCodexApiKeyUsageRejection } from './codex-api-key-usage-rejection'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { readCodexBackendOnlyUsage } from './codex-backend-only-usage'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import {
  consumeCodexRateLimitResetCreditFromBackend,
  supplementCodexRateLimitResetCredits
} from './codex-reset-credit-client'
import {
  CodexRpcMethodUnsupportedError,
  consumeCodexResetCreditViaRpc,
  readCodexRateLimitsViaRpc
} from './codex-rpc-rate-limit-probe'
import { runCodexAppServerProbe } from './codex-app-server-spawn'
import { codexUnavailable, stoppedWslHomeRefusal } from './codex-rate-limit-unavailable'

const RPC_TIMEOUT_MS = 10_000
const REDEEM_RPC_TIMEOUT_MS = 20_000

function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

async function fetchViaRpc(options?: CodexRateLimitFetchOptions): Promise<ProviderRateLimits> {
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const codexHomePath = options?.codexHomePath
  const isWslHome = Boolean(codexHomePath && parseWslUncPath(codexHomePath))
  // The home was gated before the process lock, which can wait tens of seconds; a stop since must hold.
  const refusal = isWslHome && codexHomePath ? await stoppedWslHomeRefusal(codexHomePath) : null
  if (refusal) {
    return refusal
  }
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return runCodexAppServerProbe(
    {
      codexHomePath,
      networkProxySettings: options?.networkProxySettings,
      signal: options?.signal,
      rpcTimeoutMs: RPC_TIMEOUT_MS
    },
    (ctx) => readCodexRateLimitsViaRpc({ ...ctx, fetchOptions: options })
  )
}

export async function consumeCodexRateLimitResetCredit(options: {
  codexHomePath?: string | null
  idempotencyKey: string
  networkProxySettings?: NetworkProxySettings
}): Promise<CodexRateLimitResetOutcome> {
  if (!options.idempotencyKey.trim()) {
    throw new Error('Codex reset idempotency key is required')
  }
  const authPresence = await probeCodexAuthPresence(options.codexHomePath)
  if (authPresence === 'absent') {
    throw new Error('Codex not signed in')
  }
  if (authPresence !== 'present') {
    throw new Error(
      authPresence === 'timeout'
        ? 'Timed out while checking Codex sign-in status'
        : 'Codex sign-in status is unavailable'
    )
  }
  try {
    return await withCodexHomeProcessLock(
      resolveCodexHomeProcessLockKey(options.codexHomePath),
      async () => {
        const codexHomePath = options.codexHomePath
        const isWslHome = Boolean(codexHomePath && parseWslUncPath(codexHomePath))
        const refusal =
          isWslHome && codexHomePath ? await stoppedWslHomeRefusal(codexHomePath) : null
        if (refusal) {
          throw new Error(refusal.error ?? 'WSL distro is stopped')
        }
        return runCodexAppServerProbe(
          {
            codexHomePath,
            networkProxySettings: options.networkProxySettings,
            rpcTimeoutMs: REDEEM_RPC_TIMEOUT_MS
          },
          (ctx) => consumeCodexResetCreditViaRpc({ ...ctx, idempotencyKey: options.idempotencyKey })
        )
      }
    )
  } catch (error) {
    // Older Codex CLIs lack account/rateLimitResetCredit/consume; fall back to HTTP (#5494).
    if (error instanceof CodexRpcMethodUnsupportedError) {
      return consumeCodexRateLimitResetCreditFromBackend(options, requestCodexBackend)
    }
    throw error
  }
}

async function supplementBackendMetadata(
  limits: ProviderRateLimits,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  const withWindows = await supplementCodexUsageWindows(limits, requestCodexBackend, options)
  return supplementCodexRateLimitResetCredits(withWindows, requestCodexBackend, options)
}

async function fetchBackendUsage(
  options: CodexRateLimitFetchOptions | undefined,
  readUsage = fetchCodexRateLimitsViaBackend
): Promise<ProviderRateLimits | null> {
  try {
    const result = await readUsage(requestCodexBackend, options)
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    return result?.status === 'ok'
      ? await supplementCodexRateLimitResetCredits(result, requestCodexBackend, options)
      : result
  } catch {
    return options?.signal?.aborted ? abortedCodexRateLimitResult() : null
  }
}

export async function fetchCodexRateLimits(
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  return withUsageReadingAccount(await readCodexRateLimits(options), options?.readingAccount)
}

async function readCodexRateLimits(
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const authPresence = await probeCodexAuthPresence(options?.codexHomePath, {
    signal: options?.signal
  })
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (authPresence === 'absent') {
    return codexUnavailable('Codex not signed in', 'unavailable')
  }
  if (authPresence !== 'present') {
    return codexUnavailable(
      authPresence === 'timeout'
        ? 'Timed out while checking Codex sign-in status'
        : 'Codex sign-in status is unavailable',
      'error'
    )
  }

  if (options?.backendUsageOnly) {
    // Use app-server first when no refresh or backfill is due; fall back to HTTP so an unselected login is never rotated (#48856, #15741).
    const home = options.codexHomePath
    const backfillPending = home && (await readCodexStateDbBackfillPendingStateOffMain(home))
    if (options.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (home && backfillPending === 'pending') {
      void startCodexStateDbBackfillRecoveryInBackground(home)
    } else if (await isCodexAuthFreshForAppServer(options, options.signal)) {
      if (options.signal?.aborted) {
        return abortedCodexRateLimitResult()
      }
      try {
        const rpcResult = await withCodexHomeProcessLock(
          resolveCodexHomeProcessLockKey(home),
          async () => {
            if (options.signal?.aborted) {
              return abortedCodexRateLimitResult()
            }
            // Re-check after lock wait so a token that entered Codex's refresh window never spawns app-server.
            if (!(await isCodexAuthFreshForAppServer(options, options.signal))) {
              return null
            }
            return fetchViaRpc(options)
          }
        )
        if (options.signal?.aborted) {
          return abortedCodexRateLimitResult()
        }
        if (rpcResult?.status === 'ok') {
          const supplemented = await supplementBackendMetadata(rpcResult, options)
          return options.signal?.aborted ? abortedCodexRateLimitResult() : supplemented
        }
      } catch {
        if (options.signal?.aborted) {
          return abortedCodexRateLimitResult()
        }
      }
    }
    return (
      (await fetchBackendUsage(options, readCodexBackendOnlyUsage)) ??
      codexUnavailable('Codex usage is unavailable', 'error')
    )
  }

  const isWslHome = Boolean(options?.codexHomePath && parseWslUncPath(options.codexHomePath))
  const homeRefusal =
    isWslHome && options?.codexHomePath ? await stoppedWslHomeRefusal(options.codexHomePath) : null
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (homeRefusal) {
    return homeRefusal
  }

  // On the SQLite reader worker: over UNC a sync open stalls main while 9P is busy.
  const home = options?.codexHomePath
  const backfillPending = home && (await readCodexStateDbBackfillPendingStateOffMain(home))
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (home && backfillPending === 'pending') {
    void startCodexStateDbBackfillRecoveryInBackground(home)
    // HTTP usage never opens the state DB, so it cannot contend with the backfill (#15741).
    const backendResult = await fetchBackendUsage(options)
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
    if (rpcResult.status === 'ok' || (rpcResult.status === 'unavailable' && !isWslHome)) {
      const supplemented = await supplementBackendMetadata(rpcResult, options)
      return options?.signal?.aborted ? abortedCodexRateLimitResult() : supplemented
    }
    if (isCodexAuthError(rpcResult.error)) {
      const rejection = await classifyCodexApiKeyUsageRejection(rpcResult, options)
      return options?.signal?.aborted ? abortedCodexRateLimitResult() : rejection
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
  const backendResult = await fetchBackendUsage(options)
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return backendResult ?? rpcFailure
}
