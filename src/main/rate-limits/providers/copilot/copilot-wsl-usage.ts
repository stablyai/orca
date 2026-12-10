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
import { readCopilotCliLogin, readCopilotCliUserCache } from './copilot-cli-config'
import { fetchCopilotRateLimits, resolveCopilotUsage } from './copilot-fetcher'

const CONFIG = 'config'
const CACHE = 'cache'
const MAX_FILE_BYTES = 256 * 1024

// Why one process: both non-secret Copilot CLI files come back base64-encoded in a single wsl.exe call.
// loginPath 'none' sources no profile, so only the CLI's default $HOME locations are read.
const READ_SCRIPT = `
emit() {
  if [ -f "$2" ] && [ "$(stat -c %s -- "$2" 2>/dev/null || echo ${MAX_FILE_BYTES + 1})" -le ${MAX_FILE_BYTES} ]; then
    printf '%s:' "$1"; base64 < "$2" | tr -d '\\n'; printf '\\n'
  else
    printf '%s:-\\n' "$1"
  fi
}
emit ${CONFIG} "$HOME/.copilot/config.json"
emit ${CACHE} "\${XDG_CACHE_HOME:-$HOME/.cache}/copilot/copilot-user-cache.json"
`

export type CopilotWslDeps = {
  runningState: (distro: string) => Promise<WslDistroRunningState>
  run: (spec: WslSpec) => Promise<Pick<WslResult, 'code' | 'stdout' | 'timedOut'>>
  resolve: typeof resolveCopilotUsage
}

const defaultDeps: CopilotWslDeps = {
  runningState: (distro) => readWslDistroRunningState(distro),
  run: runWslProcess,
  resolve: resolveCopilotUsage
}

function parseFiles(stdout: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const row of stdout.split('\n')) {
    const separator = row.indexOf(':')
    const name = row.slice(0, separator)
    const payload = row.slice(separator + 1).trim()
    if ((name === CONFIG || name === CACHE) && payload && payload !== '-') {
      const text = decodeWslBase64Payload(payload)
      if (text !== null) {
        files.set(name, text)
      }
    }
  }
  return files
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
  const result = await deps.run({
    script: READ_SCRIPT,
    distro,
    loginPath: 'none',
    timeoutMs: 10_000,
    maxOutputBytes: 4 * MAX_FILE_BYTES,
    signal
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(`Could not read the GitHub Copilot CLI sign-in in WSL (${distro}).`)
  }
  const files = parseFiles(result.stdout)
  const readText = (name: string): Promise<string | null> =>
    Promise.resolve(files.get(name) ?? null)
  const resolved = await deps.resolve({
    signal,
    readCliLogin: () => readCopilotCliLogin([CONFIG], readText),
    readCliCache: (login, host) =>
      readCopilotCliUserCache(login, { expectedHost: host, cachePaths: [CACHE], readText }),
    noLoginMessage: `No GitHub Copilot CLI sign-in found in WSL (${distro}) — run \`copilot login\` there.`
  })
  return resolved.rateLimits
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
