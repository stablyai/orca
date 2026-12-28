import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { decodeWslBase64Payload } from '../../../codex-accounts/runtime-home/wsl/wsl-codex-auth-batch-reader'
import {
  readWslDistroRunningState,
  type WslDistroRunningState
} from '../../../wsl/discovery/wsl-background-distro-gate'
import { runWslProcess, type WslResult, type WslSpec } from '../../../wsl/execution/wsl-runner'
import { readCopilotCliUserCache } from './copilot-cli-config'
import { fetchCopilotRateLimits, resolveCopilotUsage } from './copilot-fetcher'
import { COPILOT_LOGIN_FIELDS_FUNCTIONS, parseCopilotLoginFields } from './copilot-wsl-login-fields'

const CACHE = 'cache'
const FIELD = 'field:'
const MAX_FILE_BYTES = 256 * 1024

// Why one process: the sign-in's login and host fields and the CLI's usage cache return in one
// wsl.exe call; nothing else in config.json leaves the distro. loginPath 'none' sources no
// profile, so only the CLI's default $HOME locations are read.
export const COPILOT_WSL_READ_SCRIPT = `
${COPILOT_LOGIN_FIELDS_FUNCTIONS}
file_size() {
  stat -L -c %s -- "$1" 2>/dev/null || stat -L -f %z -- "$1" 2>/dev/null || echo ${MAX_FILE_BYTES + 1}
}
config="$HOME/.copilot/config.json"
if [ ! -f "$config" ] && [ -n "\${XDG_CONFIG_HOME:-}" ] && [ -f "$XDG_CONFIG_HOME/copilot/config.json" ]; then
  config="$XDG_CONFIG_HOME/copilot/config.json"
fi
if [ -f "$config" ] && [ "$(file_size "$config")" -le ${MAX_FILE_BYTES} ]; then
  copilot_login_fields "$config" || exit 1
  cache="\${XDG_CACHE_HOME:-$HOME/.cache}/copilot/copilot-user-cache.json"
  if [ -f "$cache" ] && [ "$(file_size "$cache")" -le ${MAX_FILE_BYTES} ]; then
    printf '${CACHE}:'; base64 < "$cache" | tr -d '\\r\\n'; printf '\\n'
  fi
fi
exit 0
`

export class CopilotWslProbeError extends Error {
  constructor(distro: string) {
    super(`Could not read the GitHub Copilot CLI sign-in in WSL (${distro}).`)
    this.name = 'CopilotWslProbeError'
  }
}

export type CopilotWslDeps = {
  runningState: (
    distro: string,
    options?: { startedAfter?: number }
  ) => Promise<WslDistroRunningState>
  run: (
    spec: WslSpec
  ) => Promise<Pick<WslResult, 'code' | 'stdout' | 'timedOut' | 'outputTruncated'>>
  resolve: typeof resolveCopilotUsage
}

const defaultDeps: CopilotWslDeps = {
  runningState: (distro, options) => readWslDistroRunningState(distro, options),
  run: runWslProcess,
  resolve: resolveCopilotUsage
}

function parseOutput(stdout: string): { fields: string[]; cache: string | null } {
  const fields: string[] = []
  let cache: string | null = null
  for (const row of stdout.split('\n')) {
    if (row.startsWith(FIELD)) {
      fields.push(row.slice(FIELD.length))
    } else if (row.startsWith(`${CACHE}:`)) {
      cache = decodeWslBase64Payload(row.slice(CACHE.length + 1).trim())
    }
  }
  return { fields, cache }
}

const NOT_SET_UP_KINDS = new Set(['missing-credentials', 'cli-unavailable'])

/** Names the distro and the Windows GitHub CLI, since a reading's default copy describes this computer. */
function describeForDistro(
  resolved: Awaited<ReturnType<typeof resolveCopilotUsage>>,
  distro: string
): ProviderRateLimits {
  const reading = resolved.rateLimits
  const where = `WSL (${distro})`
  if (!resolved.configured) {
    return {
      ...reading,
      error: `No GitHub Copilot CLI sign-in found in ${where} — run \`copilot login\` there.`
    }
  }
  const { login, mismatchLogin } = resolved.accountStatus
  if (reading.usageMetadata?.refreshNeedsGhSetup) {
    return {
      ...reading,
      error: `Showing Copilot CLI's cached usage from ${where}. Sign in the Windows GitHub CLI as @${login} to refresh.`
    }
  }
  const failureKind = reading.usageMetadata?.failureKind
  if (
    reading.status === 'ok' ||
    !login ||
    !(mismatchLogin || NOT_SET_UP_KINDS.has(failureKind ?? ''))
  ) {
    return reading
  }
  const error = mismatchLogin
    ? `Copilot in ${where} uses @${login}, but the Windows GitHub CLI is signed in as @${mismatchLogin}. Sign it in as @${login} to show these AI credits.`
    : `Copilot in ${where} is signed in as @${login}, but the Windows GitHub CLI is not signed in as that account and Copilot CLI has no fresh cached usage.`
  // Why: the distro is signed in, so a missing Windows `gh` must not read as "not set up".
  return {
    ...reading,
    error,
    usageMetadata: { source: 'cli', ...reading.usageMetadata, failureKind: 'usage-unavailable' }
  }
}

/**
 * The Copilot CLI account signed in inside one WSL distro and its AI credits. Null when the distro
 * is not running, so a usage read never boots it. AI credits belong to the GitHub account, so the
 * quota is fetched with this computer's `gh` only when it is signed in to that same login;
 * otherwise the distro CLI's own cached snapshot (or an honest unavailable reading) is used.
 */
export async function readWslCopilotUsage(
  distro: string,
  signal: AbortSignal,
  deps: CopilotWslDeps = defaultDeps
): Promise<ProviderRateLimits | null> {
  if ((await deps.runningState(distro)) !== 'running' || signal.aborted) {
    return null
  }
  let skippedNotRunning = false
  let result: Pick<WslResult, 'code' | 'stdout' | 'timedOut' | 'outputTruncated'>
  try {
    result = await deps.run({
      script: COPILOT_WSL_READ_SCRIPT,
      distro,
      loginPath: 'none',
      timeoutMs: 10_000,
      maxOutputBytes: 4 * MAX_FILE_BYTES,
      signal,
      canStart: async () => {
        const running =
          (await deps.runningState(distro, { startedAfter: performance.now() })) === 'running'
        if (!running) {
          skippedNotRunning = true
        }
        return running
      }
    })
  } catch (error) {
    if (signal.aborted) {
      return null
    }
    if (error instanceof CopilotWslProbeError) {
      throw error
    }
    throw new CopilotWslProbeError(distro)
  }
  if (signal.aborted || skippedNotRunning) {
    return null
  }
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new CopilotWslProbeError(distro)
  }
  const { fields, cache } = parseOutput(result.stdout)
  const cliLogin = parseCopilotLoginFields(fields)
  const resolved = await deps.resolve({
    signal,
    readCliLogin: () => Promise.resolve(cliLogin),
    // Why require login: a stale cache left after `copilot logout` must not count as a distro sign-in.
    readCliCache: (login, host) =>
      login
        ? readCopilotCliUserCache(login, {
            expectedHost: host,
            cachePaths: [CACHE],
            readText: () => Promise.resolve(cache)
          })
        : Promise.resolve(null)
  })
  return describeForDistro(resolved, distro)
}

/** A runtime target's Copilot reading: a WSL target reads its distro, the host target this computer. */
export async function readCopilotUsageForTarget(
  target: RateLimitRuntimeTarget,
  signal: AbortSignal
): Promise<ProviderRateLimits | null> {
  if (target.runtime !== 'wsl') {
    return (await fetchCopilotRateLimits({ signal })).rateLimits
  }
  const distro = target.wslDistro?.trim()
  // Why: an unnamed distro must never fall back to this computer's own Copilot sign-in.
  if (!distro) {
    throw new Error('No WSL distro was named for this Copilot usage read.')
  }
  return readWslCopilotUsage(distro, signal)
}
