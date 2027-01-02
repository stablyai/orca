import { getRateLimitHttpClient } from '../../rate-limit-http-client'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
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
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import {
  buildConfiguredProxyEnv,
  firstNonEmptyEnv,
  getProxyBypassRulesFromEnvironment,
  getProxyUrlFromEnvironment,
  PROXY_ENV_KEYS
} from '../../../../shared/network/network-proxy'
import {
  CODEX_FILE_AUTH_STORE_ARGS,
  CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS
} from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandAsync } from '../../../codex-cli/command'
// Import the pure helper directly so CLI-command mocks do not replace it.
import { withCliRuntimeOnPath } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { isManagedHostCodexHome, resolveCodexAgentProxyEnv } from './codex-rpc-proxy-env'
import type { CodexRpcRateLimitChild } from './codex-rpc-rate-limit-probe'
import { isCodexAuthFreshForAppServer, type CodexBackendRequest } from './codex-backend-auth'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type {
  CodexRateLimitFetchOptions,
  CodexUsageProxySettings
} from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { codexUnavailable } from './codex-rate-limit-unavailable'
import { supplementCodexRateLimitResetCredits } from './codex-reset-credit-client'
import { sendGuardedCodexGet } from './codex-usage-retry-guard'

export async function requestCodexBackend(
  url: string,
  init: RequestInit,
  options: Pick<CodexRateLimitFetchOptions, 'codexHomePath' | 'networkProxySettings'> | undefined
): Promise<Response> {
  const client = getRateLimitHttpClient()
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  const request: RequestInit = { ...init, credentials: 'omit' }
  // A WSL agent's proxy address may only resolve inside the guest.
  const isWslHome = Boolean(options?.codexHomePath && parseWslUncPath(options.codexHomePath))
  const agentProxyEnv = isWslHome
    ? null
    : resolveCodexAgentProxyEnv(process.env, options?.networkProxySettings)
  if (!agentProxyEnv) {
    return client.fetch(url, request)
  }
  // Chromium has no socks5h scheme; its socks5 already resolves names at the proxy.
  const proxy = getProxyUrlFromEnvironment({
    HTTPS_PROXY: firstNonEmptyEnv(agentProxyEnv, PROXY_ENV_KEYS)?.replace(
      /^socks5h:\/\//i,
      'socks5://'
    )
  })
  // Fail closed: the login must never leave on the app-wide route when Codex has its own proxy.
  if (!client.fetchThroughProxy || !proxy.value) {
    throw new Error('Proxy settings are invalid')
  }
  return client.fetchThroughProxy(
    {
      httpProxyUrl: proxy.value,
      httpProxyBypassRules: getProxyBypassRulesFromEnvironment(agentProxyEnv)
    },
    url,
    request
  )
}

/** Automatic GETs stop resending a bearer the endpoint keeps refusing; the user's reset POST is never held. */
function guardedCodexBackendRequest(options?: CodexRateLimitFetchOptions): CodexBackendRequest {
  return (url, init) =>
    sendGuardedCodexGet(url, init, options, () => requestCodexBackend(url, init, options))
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
    return result?.status === 'ok' && options?.backendUsageOnly !== 'plain'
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

export async function runCodexAppServerProbe<T>(
  options: {
    codexHomePath?: string | null
    networkProxySettings?: CodexUsageProxySettings
    envOverride?: NodeJS.ProcessEnv
    signal?: AbortSignal
    rpcTimeoutMs: number
    disableLazyToolInstall?: boolean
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
  const wslInfo = codexHomePath ? parseWslUncPath(codexHomePath) : null
  const isManagedHome =
    isManagedHostCodexHome(codexHomePath) ||
    Boolean(wslInfo && !wslInfo.linuxPath.replace(/\/+$/, '').endsWith('/.codex'))
  // Managed/mirror homes own auth.json; force file store so OS keyrings never shadow them (#59150).
  const codexArgs = isManagedHome
    ? [...CODEX_FILE_AUTH_STORE_ARGS, ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
    : [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
  const wslCodex = codexHomePath ? buildWslCodexCommand(codexHomePath, codexArgs, options) : null
  const codexCommand = wslCodex ? 'codex' : await resolveCodexCommandAsync()
  const baseEnv = withCliRuntimeOnPath(
    codexCommand,
    options.envOverride ?? {
      // WSL probes keep the guest's own proxy env; a Windows proxy address may not resolve there.
      ...(wslCodex
        ? processEnvWithoutCodexHome()
        : (resolveCodexAgentProxyEnv(process.env, options.networkProxySettings) ?? {
            ...process.env,
            ...buildConfiguredProxyEnv(options.networkProxySettings)
          })),
      ...(codexHomePath && !wslCodex ? { CODEX_HOME: codexHomePath } : {})
    }
  )
  const env = options.disableLazyToolInstall
    ? { ...baseEnv, ...BACKGROUND_PROBE_NO_INSTALL_ENV }
    : baseEnv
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
