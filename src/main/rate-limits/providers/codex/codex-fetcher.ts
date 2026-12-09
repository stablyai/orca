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
import { recoverHiddenProbeCwd, resolveHiddenProbeCwd } from '../../../lib/hidden-probe-cwd'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { probeCodexAuthPresence } from './codex-auth-presence'
import { classifyCodexApiKeyUsageRejection } from './codex-api-key-usage-rejection'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { readCodexBackendOnlyUsage } from './codex-backend-only-usage'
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
  supplementBackendMetadata,
  tryReadSystemDefaultCodexViaRpc
} from './codex-app-server-spawn'
import { codexUnavailable, stoppedWslHomeRefusal } from './codex-rate-limit-unavailable'

const RPC_TIMEOUT_MS = 10_000
const REDEEM_RPC_TIMEOUT_MS = 20_000
const WSL_RPC_TIMEOUT_MS = 25_000
const RPC_INIT_TIMEOUT_MS = 30_000
const WSL_RPC_INIT_TIMEOUT_MS = 40_000

async function runCodexAppServerProbe<T>(
  options: {
    codexHomePath?: string | null
    networkProxySettings?: NetworkProxySettings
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
  const codexArgs = [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
  const codexHomePath = options.codexHomePath
  const wslCodex = codexHomePath ? buildWslCodexCommand(codexHomePath, codexArgs) : null
  const codexCommand = wslCodex ? 'codex' : await resolveCodexCommandAsync()
  const env = withCliRuntimeOnPath(codexCommand, {
    ...(wslCodex ? processEnvWithoutCodexHome() : process.env),
    // WSL probes keep the guest's own proxy env; a Windows proxy address may not resolve there.
    ...(wslCodex ? {} : buildConfiguredProxyEnv(options.networkProxySettings)),
    ...(codexHomePath && !wslCodex ? { CODEX_HOME: codexHomePath } : {})
  })
  const runOnce = async (cwd: string | undefined) => {
    let spawnError: Error | null = null
    // Worker spawn avoids cold Windows process-creation stalls (#27362); bare npm shims stay visible to spawnProcess.
    const child = spawnProcessOnWorkerThread({
      program: wslCodex ? wslCodex.command : codexCommand,
      args: wslCodex ? wslCodex.args : codexArgs,
      // wsl.exe holds cwd busy for ~60s; keep probes outside profile folders (#29845).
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
      ? await recoverHiddenProbeCwd(cwd, first.spawnError)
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
    const rpcResult = await tryReadSystemDefaultCodexViaRpc(
      options,
      fetchViaRpc,
      supplementBackendMetadata
    )
    return (
      rpcResult ??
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
