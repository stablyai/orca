import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { getHiddenProbeWslCwdSetupCommands } from '../../../lib/hidden-probe-cwd'
import { getMainHttpClient } from '../../../network/http-client'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { supplementCodexRateLimitResetCredits } from './codex-reset-credit-client'

export function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

export async function supplementBackendMetadata(
  limits: ProviderRateLimits,
  options: CodexRateLimitFetchOptions | undefined,
  readUsageWindows: boolean
): Promise<ProviderRateLimits> {
  const withWindows = readUsageWindows
    ? await supplementCodexUsageWindows(limits, requestCodexBackend, options)
    : limits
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
