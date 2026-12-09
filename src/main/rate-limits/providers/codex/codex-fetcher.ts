import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { withUsageReadingAccount } from '../usage-reading-account'
import { isCodexAuthError } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandAsync } from '../../../codex-cli/command'
// Import the pure helper directly so CLI-command mocks do not replace it.
import { withCliRuntimeOnPath } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import { readCodexStateDbBackfillPendingStateOffMain } from '../../../codex/history/index/codex-state-db-off-main'
import {
  hasCodexStateDbBackfillRecoveryGivenUp,
  startCodexStateDbBackfillRecoveryInBackground
} from '../../../codex/history/index/codex-state-db-backfill-recovery'
import { recoverHiddenProbeCwdBounded, resolveHiddenProbeCwd } from '../../../lib/hidden-probe-cwd'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import {
  codexAuthPresenceFailureMessage,
  isManagedHostCodexHome,
  resolveManagedCodexAuthFallback,
  runCodexProbeWithProxyPlan
} from './codex-rpc-proxy-env'
import { probeCodexAuthPresence } from './codex-auth-presence'
import { classifyCodexApiKeyUsageRejection } from './codex-api-key-usage-rejection'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { consumeCodexRateLimitResetCreditFromBackend } from './codex-reset-credit-client'
import {
  CodexRpcMethodUnsupportedError,
  consumeCodexResetCreditViaRpc,
  readCodexRateLimitsViaRpc,
  type CodexRpcRateLimitChild
} from './codex-rpc-rate-limit-probe'
import {
  buildWslCodexCommand,
  fetchBackendUsage,
  processEnvWithoutCodexHome,
  requestCodexBackend,
  supplementBackendMetadata
} from './codex-app-server-spawn'
import { codexUnavailable, stoppedWslHomeRefusal } from './codex-rate-limit-unavailable'
import { readUnselectedSystemDefaultCodexUsage } from './codex-usage-routing'

const RPC_TIMEOUT_MS = 10_000
const REDEEM_RPC_TIMEOUT_MS = 20_000
const WSL_RPC_TIMEOUT_MS = 25_000
const RPC_INIT_TIMEOUT_MS = 30_000
const WSL_RPC_INIT_TIMEOUT_MS = 40_000

async function runCodexAppServerProbe<T>(
  options: {
    codexHomePath?: string | null
    networkProxySettings?: NetworkProxySettings
    envOverride?: NodeJS.ProcessEnv
    signal?: AbortSignal
    rpcTimeoutMs: number
  },
  run: (ctx: {
    child: CodexRpcRateLimitChild
    codexCommand: string
    initTimeoutMs: number
    rpcTimeoutMs: number
    onSpawnError: (error: Error) => void
    terminate: () => Promise<void>
  }) => Promise<T>
): Promise<T> {
  const codexHomePath = options.codexHomePath
  // Managed/mirror homes own auth.json; force file store so macOS system Keychain never shadows them (#59150).
  const codexArgs = isManagedHostCodexHome(codexHomePath)
    ? ['-c', 'cli_auth_credentials_store=file', ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
    : [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
  const wslCodex = codexHomePath ? buildWslCodexCommand(codexHomePath, codexArgs) : null
  const codexCommand = wslCodex ? 'codex' : await resolveCodexCommandAsync()
  const env = withCliRuntimeOnPath(
    codexCommand,
    options.envOverride ?? {
      ...(wslCodex ? processEnvWithoutCodexHome() : process.env),
      // WSL probes keep the guest's own proxy env; a Windows proxy address may not resolve there.
      ...(wslCodex ? {} : buildConfiguredProxyEnv(options.networkProxySettings)),
      ...(codexHomePath && !wslCodex ? { CODEX_HOME: codexHomePath } : {})
    }
  )
  const runOnce = async (cwd: string | undefined) => {
    let spawnError: Error | null = null
    const child = spawnProcessOnWorkerThread({
      program: wslCodex ? wslCodex.command : codexCommand,
      args: wslCodex ? wslCodex.args : codexArgs,
      cwd,
      env
    })
    try {
      const result = await run({
        child,
        codexCommand,
        initTimeoutMs: wslCodex ? WSL_RPC_INIT_TIMEOUT_MS : RPC_INIT_TIMEOUT_MS,
        rpcTimeoutMs: wslCodex ? WSL_RPC_TIMEOUT_MS : options.rpcTimeoutMs,
        onSpawnError: (error) => (spawnError ??= error),
        terminate: () => terminateCodexProbeChild(child)
      })
      return { ok: true as const, result, spawnError }
    } catch (error) {
      return { ok: false as const, error, spawnError }
    }
  }
  const cwd = wslCodex ? resolveWslInteropSpawnCwd() : resolveHiddenProbeCwd()
  const first = await runOnce(cwd)
  const recoveredCwd =
    !wslCodex && !options.signal?.aborted && first.spawnError
      ? await recoverHiddenProbeCwdBounded(cwd, first.spawnError, options.signal)
      : null
  const final = recoveredCwd !== null ? await runOnce(recoveredCwd) : first
  if (!final.ok) {
    throw final.error
  }
  return final.result
}

async function fetchViaRpc(options?: CodexRateLimitFetchOptions): Promise<ProviderRateLimits> {
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const codexHomePath = options?.codexHomePath
  const isWslHome = Boolean(codexHomePath && parseWslUncPath(codexHomePath))
  // The home was gated before the process lock, which can wait tens of seconds; a stop since must hold.
  const refusal = isWslHome && codexHomePath ? await stoppedWslHomeRefusal(codexHomePath) : null
  if (refusal || options?.signal?.aborted) {
    return refusal ?? abortedCodexRateLimitResult()
  }
  const isWslProbe = process.platform === 'win32' && isWslHome
  return runCodexProbeWithProxyPlan(
    codexHomePath,
    isWslProbe,
    isWslProbe ? processEnvWithoutCodexHome() : { ...process.env },
    options?.networkProxySettings,
    options?.signal,
    (attemptEnv) =>
      runCodexAppServerProbe(
        {
          codexHomePath,
          networkProxySettings: options?.networkProxySettings,
          envOverride: attemptEnv,
          signal: options?.signal,
          rpcTimeoutMs: RPC_TIMEOUT_MS
        },
        (ctx) => readCodexRateLimitsViaRpc({ ...ctx, fetchOptions: options })
      )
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
  const wslBackendResult = wslHome ? await fetchBackendUsage(options) : null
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
    void startCodexStateDbBackfillRecoveryInBackground(home)
    // HTTP usage never opens the state DB, so it cannot contend with the backfill (#15741).
    const backendResult = wslHome ? wslBackendResult : await fetchBackendUsage(options)
    const result = options?.signal?.aborted ? abortedCodexRateLimitResult() : backendResult
    if (result) {
      return result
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
