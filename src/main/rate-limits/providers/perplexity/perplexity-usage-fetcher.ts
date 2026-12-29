import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import { runProcess } from '@orca/process-host'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import {
  resolveHiddenProbeCwdAsync,
  withHiddenProbeCwdRecovery
} from '../../../lib/hidden-probe-cwd'
import { perplexityInstallDirectories } from '../../../perplexity/perplexity-install-directories'
import { inheritWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { isPerplexitySignedOut, parsePerplexityUsageStdout } from './perplexity-usage-response'

// Reads the account's allowance without starting a task.
const USAGE_ARGS: readonly string[] = ['computer', 'usage', '--json']
// The shared fetch queue waits for this read; a normal one takes 1-2s.
const USAGE_TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 64 * 1024

function failure(
  status: 'unavailable' | 'error',
  failureKind: UsageRateLimitFailureKind,
  error: string
): ProviderRateLimits {
  return {
    provider: 'perplexity',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

// Runs on the execution owner's machine; remote owners publish their own reading.
export async function fetchPerplexityRateLimits(options: {
  signal: AbortSignal
  /** The agent's own environment from Settings, so usage reads the account chats run on. */
  launchEnv?: Record<string, string>
}): Promise<ProviderRateLimits> {
  const { signal, launchEnv } = options
  // Perplexity lives on the login-shell PATH, not Electron's.
  const baseEnv = await hostShellEnvironment()
  const env: NodeJS.ProcessEnv = {
    ...overlayEnvironmentVariables(baseEnv, launchEnv, process.platform),
    ...BACKGROUND_PROBE_NO_INSTALL_ENV
  }
  inheritWindowsDiscoveryPath(baseEnv, env, process.platform)
  const searchPath = [env.PATH, ...perplexityInstallDirectories(env.HOME ?? homedir())]
    .filter(Boolean)
    .join(delimiter)
  const program = await resolveCommandOnLocalPath(TUI_AGENT_CONFIG.perplexity.detectCmd, {
    platform: process.platform,
    env: process.platform === 'win32' ? env : { ...env, PATH: searchPath }
  })
  if (!program) {
    return failure(
      'unavailable',
      'cli-unavailable',
      'Perplexity usage is unavailable. The Perplexity CLI (`perplexity`) was not found on this machine.'
    )
  }
  const result = await withHiddenProbeCwdRecovery(
    await resolveHiddenProbeCwdAsync(),
    (cwd) =>
      runProcess({
        program,
        args: USAGE_ARGS,
        env,
        cwd,
        signal,
        timeoutMs: USAGE_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES
      }),
    { signal }
  )
  if (result.timedOut || result.signal !== null) {
    return failure(
      'error',
      'usage-unavailable',
      'Perplexity usage is unavailable. The Perplexity CLI did not answer in time.'
    )
  }
  if (result.code !== 0) {
    return isPerplexitySignedOut(result.stdout) || isPerplexitySignedOut(result.stderr)
      ? failure(
          'unavailable',
          'missing-credentials',
          'Perplexity usage is unavailable. Sign in with `perplexity login`, then refresh usage.'
        )
      : failure(
          'error',
          'server',
          'Perplexity usage is unavailable. The Perplexity usage request failed.'
        )
  }
  return (
    parsePerplexityUsageStdout(result.stdout, Date.now()) ??
    failure(
      'error',
      'parse',
      'Perplexity usage is unavailable. The Perplexity CLI returned an unrecognized usage response.'
    )
  )
}
