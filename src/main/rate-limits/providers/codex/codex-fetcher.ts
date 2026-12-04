import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { withUsageReadingAccount } from '../usage-reading-account'
import {
  isCodexAuthError,
  isCodexSignInMissingError
} from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommand } from '../../../codex-cli/command'
// Import the pure helper directly so CLI-command mocks do not replace it.
import { withCliRuntimeOnPath } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import { isCodexStateDbBackfillPending } from '../../../codex/history/index/codex-state-db'
import {
  hasCodexStateDbBackfillRecoveryGivenUp,
  startCodexStateDbBackfillRecoveryInBackground
} from '../../../codex/history/index/codex-state-db-backfill-recovery'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { getMainHttpClient } from '../../../network/http-client'
import { codexAuthPresenceRefusal, probeCodexAuthPresence } from './codex-auth-presence'
import {
  clearCodexCredentialStoreSignedOut,
  recordCodexCredentialStoreSignedOut
} from './codex-credential-store-signed-out-backoff'
import { classifyCodexApiKeyUsageRejection } from './codex-api-key-usage-rejection'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { readCodexBackendOnlyUsage } from './codex-backend-only-usage'
import { abortedCodexRateLimitResult, codexUnavailable } from './codex-rate-limit-fetch-result'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import {
  consumeCodexRateLimitResetCreditFromBackend,
  supplementCodexRateLimitResetCredits
} from './codex-reset-credit-client'
import { readCodexRateLimitsViaRpc } from './codex-rpc-rate-limit-probe'
import {
  getHiddenProbeWslCwdSetupCommands,
  recoverHiddenProbeCwd,
  resolveHiddenProbeCwd
} from '../../../lib/hidden-probe-cwd'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const RPC_TIMEOUT_MS = 10_000
const WSL_RPC_TIMEOUT_MS = 25_000
const RPC_INIT_TIMEOUT_MS = 30_000
const WSL_RPC_INIT_TIMEOUT_MS = 40_000

function buildWslCodexCommand(
  codexHomePath: string,
  args: string[]
): { command: string; args: string[] } | null {
  const wslInfo = parseWslUncPath(codexHomePath)
  if (process.platform !== 'win32' || !wslInfo) {
    return null
  }
  const setupCommands = [
    ...getHiddenProbeWslCwdSetupCommands(),
    `export CODEX_HOME=${quotePosixShell(wslInfo.linuxPath)}`
  ].join(' && ')
  const execSuffix = `${args.map(quotePosixShell).join(' ')} <&3 >&4 3<&- 4>&-`
  const loginShellCommand = buildWslLoginShellCommand(
    [setupCommands, `exec codex ${execSuffix}`].join(' && ')
  )
  const command = [
    'exec 3<&0',
    'exec 4>&1',
    'exec </dev/null',
    'exec >/dev/null',
    loginShellCommand
  ].join('\n')
  return {
    command: windowsSystem32Binary('wsl.exe'),
    args: buildWslExecArgs(wslInfo.distro, ['sh', '-c', command])
  }
}

/** A background poll must not start a stopped distro (E9); the home gate ran before slow awaits. */
async function stoppedWslHomeRefusal(codexHomePath: string): Promise<ProviderRateLimits | null> {
  const blocked = await blockedWslDistroForPath(codexHomePath)
  if (!blocked) {
    return null
  }
  return codexUnavailable(
    blocked.state === 'stopped'
      ? wslDistroStoppedMessage(blocked.distro, false)
      : wslDistroUnverifiableMessage(blocked.distro),
    'error'
  )
}

function processEnvWithoutCodexHome(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.CODEX_HOME
  return env
}

function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

async function fetchViaRpc(options?: CodexRateLimitFetchOptions): Promise<ProviderRateLimits> {
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const codexArgs = [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
  const codexHomePath = options?.codexHomePath
  const wslCodex = codexHomePath ? buildWslCodexCommand(codexHomePath, codexArgs) : null
  // The home was gated before the process lock, which can wait tens of seconds; a stop since must hold.
  const refusal = wslCodex && codexHomePath ? await stoppedWslHomeRefusal(codexHomePath) : null
  if (refusal) {
    return refusal
  }
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const codexCommand = wslCodex ? 'codex' : resolveCodexCommand()
  const env = withCliRuntimeOnPath(codexCommand, {
    ...(wslCodex ? processEnvWithoutCodexHome() : process.env),
    // WSL probes keep the guest's own proxy env; a Windows proxy address may not resolve there.
    ...(wslCodex ? {} : buildConfiguredProxyEnv(options?.networkProxySettings)),
    ...(options?.codexHomePath && !wslCodex ? { CODEX_HOME: options.codexHomePath } : {})
  })
  const runRpcProbe = async (cwd: string | undefined) => {
    let spawnError: Error | null = null
    // Worker spawn avoids cold Windows process-creation stalls (#27362); bare npm shims stay visible to spawnProcess.
    const child = spawnProcessOnWorkerThread({
      program: wslCodex ? wslCodex.command : codexCommand,
      args: wslCodex ? wslCodex.args : codexArgs,
      // wsl.exe holds cwd busy for ~60s; keep probes outside profile folders (#29845).
      cwd,
      env
    })
    const result = await readCodexRateLimitsViaRpc({
      child,
      codexCommand,
      initTimeoutMs: wslCodex ? WSL_RPC_INIT_TIMEOUT_MS : RPC_INIT_TIMEOUT_MS,
      rpcTimeoutMs: wslCodex ? WSL_RPC_TIMEOUT_MS : RPC_TIMEOUT_MS,
      fetchOptions: options,
      onSpawnError: (error) => (spawnError ??= error),
      terminate: () => terminateCodexProbeChild(child)
    })
    return { result, spawnError }
  }
  const cwd = wslCodex ? resolveWslInteropSpawnCwd() : resolveHiddenProbeCwd()
  const first = await runRpcProbe(cwd)
  const recoveredCwd =
    !wslCodex && !options?.signal?.aborted && first.spawnError
      ? await recoverHiddenProbeCwd(cwd, first.spawnError)
      : null
  return recoveredCwd !== null ? (await runRpcProbe(recoveredCwd)).result : first.result
}

export function consumeCodexRateLimitResetCredit(options: {
  codexHomePath?: string | null
  idempotencyKey: string
}): Promise<CodexRateLimitResetOutcome> {
  return consumeCodexRateLimitResetCreditFromBackend(options, requestCodexBackend)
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
  const authProbe = await probeCodexAuthPresence(options?.codexHomePath, {
    signal: options?.signal
  })
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  const refusal = codexAuthPresenceRefusal(authProbe.presence)
  if (refusal) {
    return codexUnavailable(refusal.error, refusal.status)
  }
  const credentialStore =
    authProbe.presence === 'credential-store' ? authProbe.credentialStore : null

  // HTTP reads need auth.json tokens; a credential-store sign-in is readable only through Codex.
  if (options?.backendUsageOnly && !credentialStore) {
    return (
      (await fetchBackendUsage(options, readCodexBackendOnlyUsage)) ??
      codexUnavailable('Codex usage is unavailable', 'error')
    )
  }
  const isWslHome = Boolean(options?.codexHomePath && parseWslUncPath(options.codexHomePath))
  const wslBackendResult = isWslHome ? await fetchBackendUsage(options) : null
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (wslBackendResult?.status === 'ok') {
    return wslBackendResult
  }

  // The pending check reads state.sqlite over UNC after the auth probe and HTTP read.
  const homeRefusal =
    isWslHome && options?.codexHomePath ? await stoppedWslHomeRefusal(options.codexHomePath) : null
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (homeRefusal) {
    return wslBackendResult ?? homeRefusal
  }
  if (options?.codexHomePath && isCodexStateDbBackfillPending(options.codexHomePath)) {
    void startCodexStateDbBackfillRecoveryInBackground(options.codexHomePath)
    // HTTP usage never opens the state DB, so it cannot contend with the backfill (#15741).
    const backendResult = isWslHome ? wslBackendResult : await fetchBackendUsage(options)
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (backendResult) {
      return backendResult
    }
    return codexUnavailable(
      hasCodexStateDbBackfillRecoveryGivenUp(options.codexHomePath)
        ? `Codex could not rebuild its session index in ${options.codexHomePath}; restart Orca to retry (a codex wrapper that sets CODEX_HOME can cause this)`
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
      if (credentialStore && rpcResult.status === 'ok') {
        clearCodexCredentialStoreSignedOut(credentialStore.home)
      }
      if (rpcResult.status === 'unavailable' && wslBackendResult) {
        return wslBackendResult
      }
      const supplemented = await supplementBackendMetadata(rpcResult, options)
      return options?.signal?.aborted ? abortedCodexRateLimitResult() : supplemented
    }
    if (credentialStore && isCodexSignInMissingError(rpcResult.error)) {
      recordCodexCredentialStoreSignedOut(credentialStore)
      return codexUnavailable('Codex not signed in', 'unavailable')
    }
    if (isCodexAuthError(rpcResult.error)) {
      const rejection = await classifyCodexApiKeyUsageRejection(rpcResult, options)
      if (options?.signal?.aborted) {
        return abortedCodexRateLimitResult()
      }
      return rejection.usageMetadata?.failureKind === 'usage-unavailable'
        ? rejection
        : (wslBackendResult ?? rejection)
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
  const backendResult = isWslHome ? wslBackendResult : await fetchBackendUsage(options)
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return backendResult ?? rpcFailure
}
