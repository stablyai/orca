import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import {
  configuredPerplexityCommand,
  runPerplexityCommand
} from '../../../perplexity/perplexity-command'
import { inheritWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import type { PerplexityLaunchSettings } from '../../service/service-types'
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
  /** The agent's own Command and environment from Settings, so usage runs the CLI chats run, on
   *  their account. */
  launchSettings?: PerplexityLaunchSettings
}): Promise<ProviderRateLimits> {
  const { signal, launchSettings } = options
  const launchEnv = launchSettings?.agentDefaultEnv?.perplexity
  // Perplexity lives on the login-shell PATH, not Electron's.
  const baseEnv = await hostShellEnvironment()
  const env: NodeJS.ProcessEnv = {
    ...overlayEnvironmentVariables(baseEnv, launchEnv, process.platform),
    ...BACKGROUND_PROBE_NO_INSTALL_ENV
  }
  inheritWindowsDiscoveryPath(baseEnv, env, process.platform)
  // The chat refuses a Command setting that can't run too.
  const configured = await configuredPerplexityCommand(launchSettings, env, signal).catch(
    () => null
  )
  if (configured === null && !signal.aborted) {
    return failure(
      'unavailable',
      'cli-unavailable',
      "Perplexity usage is unavailable. The Perplexity Command setting doesn't name a program Orca can run."
    )
  }
  const result =
    configured === null
      ? null
      : await runPerplexityCommand({
          args: USAGE_ARGS,
          ...(configured ? { configured } : {}),
          env,
          signal,
          timeoutMs: USAGE_TIMEOUT_MS,
          maxOutputBytes: MAX_OUTPUT_BYTES
        })
  if (signal.aborted || result?.timedOut || (result && result.signal !== null)) {
    return failure(
      'error',
      'usage-unavailable',
      'Perplexity usage is unavailable. The Perplexity CLI did not answer in time.'
    )
  }
  if (!result) {
    return failure(
      'unavailable',
      'cli-unavailable',
      'Perplexity usage is unavailable. The Perplexity CLI (`perplexity`) was not found on this machine.'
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
