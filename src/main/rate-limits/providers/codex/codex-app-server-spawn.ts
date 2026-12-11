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
import { getHiddenProbeWslCwdSetupCommands } from '../../../lib/hidden-probe-cwd'
import { getMainHttpClient } from '../../../network/http-client'
import { isCodexAuthFreshForAppServer } from './codex-backend-auth'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { codexUnavailable } from './codex-rate-limit-unavailable'
import { supplementCodexRateLimitResetCredits } from './codex-reset-credit-client'

export function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

export async function supplementBackendMetadata(
  limits: ProviderRateLimits,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  const withWindows = await supplementCodexUsageWindows(limits, requestCodexBackend, options)
  return supplementCodexRateLimitResetCredits(withWindows, requestCodexBackend, options)
}

export async function fetchBackendUsage(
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

export function buildWslCodexCommand(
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

export function processEnvWithoutCodexHome(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.CODEX_HOME
  return env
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
