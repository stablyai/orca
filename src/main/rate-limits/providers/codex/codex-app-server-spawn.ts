import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { readCodexStateDbBackfillPendingStateOffMain } from '../../../codex/history/index/codex-state-db-off-main'
import {
  hasCodexStateDbBackfillRecoveryGivenUp,
  startCodexStateDbBackfillRecoveryInBackground
} from '../../../codex/history/index/codex-state-db-backfill-recovery'
import {
  getHiddenProbeWslCwdSetupCommands,
  recoverHiddenProbeCwdBounded,
  resolveHiddenProbeCwd
} from '../../../lib/hidden-probe-cwd'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import { getMainHttpClient } from '../../../network/http-client'
import {
  buildConfiguredProxyEnv,
  PROXY_ENVIRONMENT_KEYS
} from '../../../../shared/network/network-proxy'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandAsync } from '../../../codex-cli/command'
import { withCliRuntimeOnPathAsync } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { isManagedHostCodexHome } from './codex-rpc-proxy-env'
import type { CodexRpcRateLimitChild } from './codex-rpc-rate-limit-probe'
import { isCodexAuthFreshForAppServer, type CodexBackendRequest } from './codex-backend-auth'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type {
  CodexProbeOptions,
  CodexRateLimitFetchOptions
} from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { codexUnavailable } from './codex-rate-limit-unavailable'
import { supplementCodexRateLimitResetCredits } from './codex-reset-credit-client'
import { sendGuardedCodexGet } from './codex-usage-retry-guard'

export function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

/** Automatic GETs stop resending a bearer the endpoint keeps refusing; the user's reset POST is never held. */
function guardedCodexBackendRequest(options?: CodexRateLimitFetchOptions): CodexBackendRequest {
  return (url, init) =>
    sendGuardedCodexGet(url, init, options, () => requestCodexBackend(url, init))
}

export async function supplementBackendMetadata(
  limits: ProviderRateLimits,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  const request = guardedCodexBackendRequest(options)
  const withWindows = await supplementCodexUsageWindows(limits, request, options)
  return supplementCodexRateLimitResetCredits(withWindows, request, options)
}

export async function fetchBackendUsage(
  options: CodexRateLimitFetchOptions | undefined,
  readUsage = fetchCodexRateLimitsViaBackend
): Promise<ProviderRateLimits | null> {
  const request = guardedCodexBackendRequest(options)
  try {
    const result = await readUsage(request, options)
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    return result?.status === 'ok'
      ? await supplementCodexRateLimitResetCredits(result, request, options)
      : result
  } catch {
    return options?.signal?.aborted ? abortedCodexRateLimitResult() : null
  }
}

const WSL_NO_INSTALL_EXPORT_COMMANDS = Object.entries(BACKGROUND_PROBE_NO_INSTALL_ENV).map(
  ([key, value]) => `export ${key}=${quotePosixShell(value)}`
)

export function buildWslCodexCommand(
  codexHomePath: string,
  args: string[],
  options?: { disableLazyToolInstall?: boolean }
): { command: string; args: string[] } | null {
  const wslInfo = parseWslUncPath(codexHomePath)
  if (process.platform !== 'win32' || !wslInfo) {
    return null
  }
  const setupCommands = [
    ...getHiddenProbeWslCwdSetupCommands(),
    `export CODEX_HOME=${quotePosixShell(wslInfo.linuxPath)}`,
    ...(options?.disableLazyToolInstall ? WSL_NO_INSTALL_EXPORT_COMMANDS : [])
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

export function processEnvWithoutCodexHome(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.CODEX_HOME
  return env
}

const WSL_RPC_TIMEOUT_MS = 25_000
const RPC_INIT_TIMEOUT_MS = 30_000
const WSL_RPC_INIT_TIMEOUT_MS = 40_000

type CodexAppServerProbeOptions = CodexProbeOptions & {
  envOverride?: NodeJS.ProcessEnv
  signal?: AbortSignal
  rpcTimeoutMs: number
  disableLazyToolInstall?: boolean
}

// The probe owns account selection and the proxy route, even for a custom wrapper.
const PROBE_ENV_KEYS = new Set([
  'HOME',
  'USERPROFILE',
  'CODEX_HOME',
  'ORCA_CODEX_HOME',
  ...PROXY_ENVIRONMENT_KEYS
])

async function hostCodexInvocation(
  options: CodexAppServerProbeOptions,
  args: string[],
  signal?: AbortSignal
) {
  const override = await options.resolveHostCommand?.(signal)
  const command = override?.command ?? (await resolveCodexCommandAsync({ signal }))
  const base = options.envOverride ?? {
    ...process.env,
    ...buildConfiguredProxyEnv(options.networkProxySettings),
    ...(options.codexHomePath ? { CODEX_HOME: options.codexHomePath } : {})
  }
  let env = base
  if (override) {
    const overlay = Object.entries(override.env).filter(
      ([key]) => !PROBE_ENV_KEYS.has(process.platform === 'win32' ? key.toUpperCase() : key)
    )
    env = overlayEnvironmentVariables(base, Object.fromEntries(overlay), process.platform)
  }
  return {
    command,
    configured: Boolean(override),
    args: override ? [...override.prefixArgs, ...args] : args,
    env: await withCliRuntimeOnPathAsync(command, env, { signal })
  }
}

export async function runCodexAppServerProbe<T>(
  options: CodexAppServerProbeOptions,
  run: (ctx: {
    child: CodexRpcRateLimitChild
    codexCommand: string
    configured: boolean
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
  const wslCodex = codexHomePath ? buildWslCodexCommand(codexHomePath, codexArgs, options) : null
  const signal =
    !wslCodex && options.resolveHostCommand
      ? abortSignalWithTimeout(options.signal, options.rpcTimeoutMs)
      : options.signal
  const invocation = wslCodex
    ? { ...wslCodex, configured: false, env: options.envOverride ?? processEnvWithoutCodexHome() }
    : await waitForPromiseWithSignal(hostCodexInvocation(options, codexArgs, signal), signal)
  const codexCommand = wslCodex ? 'codex' : invocation.command
  const runOnce = async (cwd: string | undefined) => {
    options.signal?.throwIfAborted()
    let spawnError: Error | null = null
    const child = spawnProcessOnWorkerThread({
      program: invocation.command,
      args: invocation.args,
      cwd,
      env: options.disableLazyToolInstall
        ? { ...invocation.env, ...BACKGROUND_PROBE_NO_INSTALL_ENV }
        : invocation.env
    })
    try {
      const result = await run({
        child,
        codexCommand,
        configured: invocation.configured,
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

export async function readCodexUsageDuringStateDbBackfill(
  home: string,
  wslHome: string | null,
  wslBackendResult: ProviderRateLimits | null,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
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

/**
 * Unselected System default: use app-server first when no refresh or backfill is due;
 * return null to fall back to HTTP so an unselected login is never rotated (#48856, #15741).
 */
export async function tryReadSystemDefaultCodexViaRpc(
  options: CodexRateLimitFetchOptions,
  fetchViaRpc: (
    opts: CodexRateLimitFetchOptions,
    canRunLockedAttempt?: () => Promise<boolean>
  ) => Promise<ProviderRateLimits | null>,
  supplement: (
    limits: ProviderRateLimits,
    opts: CodexRateLimitFetchOptions
  ) => Promise<ProviderRateLimits>
): Promise<ProviderRateLimits | null> {
  const home = options.codexHomePath
  const backfillPending = home && (await readCodexStateDbBackfillPendingStateOffMain(home))
  if (options.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  if (home && backfillPending === 'pending') {
    void startCodexStateDbBackfillRecoveryInBackground(home)
    return null
  }
  if (!(await isCodexAuthFreshForAppServer(options, options.signal))) {
    return options.signal?.aborted ? abortedCodexRateLimitResult() : null
  }
  if (options.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  try {
    // Re-check inside each locked attempt so a token that entered Codex's refresh window never spawns app-server.
    const rpcResult = await fetchViaRpc(options, () =>
      isCodexAuthFreshForAppServer(options, options.signal)
    )
    if (options.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (rpcResult?.status === 'ok') {
      const supplemented = await supplement(rpcResult, options)
      return options.signal?.aborted ? abortedCodexRateLimitResult() : supplemented
    }
  } catch {
    if (options.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
  }
  return null
}
