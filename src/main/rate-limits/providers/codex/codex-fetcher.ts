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
import { invalidateSystemProxyLookupCache } from '../../../network/system-proxy-lookup-cache'
import {
  clearCodexPacProxyFailure,
  codexAuthPresenceFailureMessage,
  markCodexPacProxyFailed,
  resolveCodexHostProxyPlan,
  resolveManagedCodexAuthFallback,
  runCodexProbeWithProxyPlan,
  shouldRetryCodexPacProxyFailure
} from './codex-rpc-proxy-env'
import { probeCodexAuthPresence } from './codex-auth-presence'
import {
  codexProbeKey,
  heldCodexProbeReplay,
  runGuardedCodexProbe
} from './codex-usage-retry-guard'
import { classifyCodexApiKeyUsageRejection } from './codex-api-key-usage-rejection'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { consumeCodexRateLimitResetCreditFromBackend } from './codex-reset-credit-client'
import {
  CodexRpcMethodUnsupportedError,
  consumeCodexResetCreditViaRpc,
  readCodexRateLimitsViaRpc
} from './codex-rpc-rate-limit-probe'
import {
  fetchBackendUsage,
  processEnvWithoutCodexHome,
  readCodexUsageDuringStateDbBackfill,
  requestCodexBackend,
  runCodexAppServerProbe,
  supplementBackendMetadata
} from './codex-app-server-spawn'
import { codexUnavailable, stoppedWslHomeRefusal } from './codex-rate-limit-unavailable'
import { readUnselectedSystemDefaultCodexUsage } from './codex-usage-routing'

const RPC_TIMEOUT_MS = 10_000
const REDEEM_RPC_TIMEOUT_MS = 20_000
async function fetchViaRpc(
  options?: CodexRateLimitFetchOptions,
  canRunLockedAttempt?: () => Promise<boolean>
): Promise<ProviderRateLimits | null> {
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const codexHomePath = options?.codexHomePath
  const isWslHome = Boolean(codexHomePath && parseWslUncPath(codexHomePath))
  const isWslProbe = process.platform === 'win32' && isWslHome
  const lockKey = resolveCodexHomeProcessLockKey(codexHomePath)
  const probeKey = await codexProbeKey(options)
  // Check before queueing on the home lock, which can wait behind chat spawns for tens of seconds.
  const held = heldCodexProbeReplay(probeKey, options)
  if (held !== undefined) {
    return held
  }
  return runCodexProbeWithProxyPlan(
    codexHomePath,
    isWslProbe,
    isWslProbe ? processEnvWithoutCodexHome() : { ...process.env },
    options?.networkProxySettings,
    options?.signal,
    (attemptEnv) =>
      withCodexHomeProcessLock(lockKey, async () => {
        if (options?.signal?.aborted) {
          return abortedCodexRateLimitResult()
        }
        if (canRunLockedAttempt && !(await canRunLockedAttempt())) {
          return options?.signal?.aborted ? abortedCodexRateLimitResult() : null
        }
        if (options?.signal?.aborted) {
          return abortedCodexRateLimitResult()
        }
        // The home was gated before the process lock, which can wait tens of seconds; a stop since must hold.
        const refusal =
          isWslHome && codexHomePath ? await stoppedWslHomeRefusal(codexHomePath) : null
        if (refusal || options?.signal?.aborted) {
          return refusal ?? abortedCodexRateLimitResult()
        }
        return runGuardedCodexProbe(probeKey, options, (onContact) =>
          runCodexAppServerProbe(
            {
              codexHomePath,
              networkProxySettings: options?.networkProxySettings,
              envOverride: attemptEnv,
              signal: options?.signal,
              rpcTimeoutMs: RPC_TIMEOUT_MS,
              disableLazyToolInstall: true
            },
            (ctx) => readCodexRateLimitsViaRpc({ ...ctx, fetchOptions: options, onContact })
          )
        )
      })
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
  if (authPresence !== 'present') {
    throw new Error(codexAuthPresenceFailureMessage(authPresence))
  }
  const codexHomePath = options.codexHomePath
  const isWslHome = Boolean(codexHomePath && parseWslUncPath(codexHomePath))
  const isWslProbe = process.platform === 'win32' && isWslHome
  const lockKey = resolveCodexHomeProcessLockKey(codexHomePath)
  const baseEnv = isWslProbe ? processEnvWithoutCodexHome() : { ...process.env }
  const proxyPlan = isWslProbe
    ? { attempts: [{ env: baseEnv, routeKey: null, isDirect: true }] }
    : await resolveCodexHostProxyPlan(
        codexHomePath ? { ...baseEnv, CODEX_HOME: codexHomePath } : baseEnv,
        options.networkProxySettings,
        undefined
      )
  let lastError: unknown
  for (let i = 0; i < proxyPlan.attempts.length; i += 1) {
    const attempt = proxyPlan.attempts[i]!
    try {
      const outcome = await withCodexHomeProcessLock(lockKey, async () => {
        const refusal =
          isWslHome && codexHomePath ? await stoppedWslHomeRefusal(codexHomePath) : null
        if (refusal) {
          throw new Error(refusal.error ?? 'WSL distro is stopped')
        }
        return runCodexAppServerProbe(
          {
            codexHomePath,
            networkProxySettings: options.networkProxySettings,
            envOverride: attempt.env,
            rpcTimeoutMs: REDEEM_RPC_TIMEOUT_MS
          },
          (ctx) => consumeCodexResetCreditViaRpc({ ...ctx, idempotencyKey: options.idempotencyKey })
        )
      })
      clearCodexPacProxyFailure(attempt.routeKey)
      return outcome
    } catch (error) {
      // Older Codex CLIs lack account/rateLimitResetCredit/consume; fall back to HTTP (#5494).
      if (error instanceof CodexRpcMethodUnsupportedError) {
        return consumeCodexRateLimitResetCreditFromBackend(options, (url, init) =>
          requestCodexBackend(url, init, options.networkProxySettings)
        )
      }
      lastError = error
      const retryableProxyFailure = shouldRetryCodexPacProxyFailure(
        error instanceof Error ? error.message : String(error)
      )
      if (retryableProxyFailure && proxyPlan.fromSystemProxyLookup) {
        invalidateSystemProxyLookupCache()
      }
      if (i + 1 === proxyPlan.attempts.length || !retryableProxyFailure) {
        throw error
      }
      markCodexPacProxyFailed(attempt.routeKey)
    }
  }
  throw lastError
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
  if (authPresence !== 'present') {
    return codexUnavailable(
      codexAuthPresenceFailureMessage(authPresence),
      authPresence === 'absent' ? 'unavailable' : 'error'
    )
  }

  if (options?.backendUsageOnly) {
    return readUnselectedSystemDefaultCodexUsage(options, fetchViaRpc)
  }

  const home = options?.codexHomePath
  const wslHome = home && parseWslUncPath(home) ? home : null
  const wslBackendResult = wslHome
    ? await fetchBackendUsage({ ...options, withoutRefreshRetry: true })
    : null
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (wslBackendResult?.status === 'ok') {
    return wslBackendResult
  }

  // The pending check reads state.sqlite over UNC after the auth probe and HTTP read.
  const homeRefusal = wslHome ? await stoppedWslHomeRefusal(wslHome) : null
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (homeRefusal) {
    return wslBackendResult ?? homeRefusal
  }

  // On the SQLite reader worker: over UNC a sync open stalls main while 9P is busy.
  const backfillPending = home && (await readCodexStateDbBackfillPendingStateOffMain(home))
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (home && backfillPending === 'pending') {
    return readCodexUsageDuringStateDbBackfill(home, wslHome, wslBackendResult, options)
  }

  let rpcFailure: ProviderRateLimits
  try {
    const rpcResult = (await fetchViaRpc(options)) ?? codexUnavailable('RPC failed', 'error')
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (rpcResult.status === 'ok' || rpcResult.status === 'unavailable') {
      if (rpcResult.status === 'unavailable' && wslBackendResult) {
        return wslBackendResult
      }
      const supplemented = await supplementBackendMetadata(rpcResult, options)
      return options?.signal?.aborted ? abortedCodexRateLimitResult() : supplemented
    }
    if (isCodexAuthError(rpcResult.error)) {
      const rejection = await classifyCodexApiKeyUsageRejection(rpcResult, options)
      if (options?.signal?.aborted) {
        return abortedCodexRateLimitResult()
      }
      if (wslBackendResult && rejection.usageMetadata?.failureKind !== 'usage-unavailable') {
        return wslBackendResult
      }
      return await resolveManagedCodexAuthFallback(
        rejection,
        Boolean(wslHome),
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
  const backendResult = wslHome ? wslBackendResult : await fetchBackendUsage(options)
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return backendResult ?? rpcFailure
}
