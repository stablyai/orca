import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import { readWslDistroRunningState } from '../../../wsl/discovery/wsl-background-distro-gate'
import { peekWslGuestEnvironment } from '../../../wsl/execution/wsl-guest-environment'
import { runWslProcess, type WslResult } from '../../../wsl/execution/wsl-runner'
import { fetchGrokRateLimits } from './grok-fetcher'
import {
  grokRejectedUsageCommand,
  grokUsageResult,
  parseGrokCliUsageStdout
} from './grok-usage-result'

const SIGNED_OUT = 'signed-out'
const SIGNED_IN = 'signed-in'
const NO_CLI = 'no-cli'
const NO_USAGE_COMMAND = 'no-usage-command'
const WSL_USAGE_TIMEOUT_MS = 25_000
const MAX_OUTPUT_BYTES = 64 * 1024
// Depends on the account's plan, not on the CLI's version.
const PLAN_USAGE_REFUSAL = /can['’]?t show your plan['’]?s usage here/i

// Why check --help first: a Grok CLI without `usage` would take the word as a prompt and start a session.
// Why skip /mnt/<drive>: a Windows Grok on the interop PATH would report the Windows account.
// Why limit each command: ending wsl.exe at its timeout can leave them running in the distro.
export const GROK_WSL_USAGE_SCRIPT = `
limit() {
  if command -v timeout >/dev/null 2>&1; then
    timeout -s KILL "$@"
  else
    shift
    "$@"
  fi
}
if ! grep -q '"key"' "\${GROK_HOME:-$HOME/.grok}/auth.json" 2>/dev/null; then
  echo ${SIGNED_OUT}
  exit 0
fi
echo ${SIGNED_IN}
grok=
for candidate in "$(command -v grok 2>/dev/null)" "$HOME/.local/bin/grok" "$HOME/.grok/bin/grok"; do
  case "$candidate" in ''|/mnt/[a-z]/*) continue ;; esac
  if [ -x "$candidate" ]; then
    grok=$candidate
    break
  fi
done
if [ -z "$grok" ]; then
  echo ${NO_CLI}
  exit 0
fi
cd / || exit 1
help=$(limit 5 "$grok" --help 2>/dev/null </dev/null) || exit 1
if ! printf '%s\\n' "$help" | (
  commands=
  while read -r word _; do
    case "$word" in
      Commands:) commands=1 ;;
      usage) [ -z "$commands" ] || exit 0 ;;
    esac
  done
  exit 1
); then
  echo ${NO_USAGE_COMMAND}
  exit 0
fi
limit 15 "$grok" usage --json </dev/null
`

/** Maps the script's output; null when it ended before it could tell whether the distro is signed in. */
export function parseGrokWslUsage(
  result: Pick<WslResult, 'code' | 'stdout' | 'stderr' | 'timedOut' | 'environmentResolved'>
): ProviderRateLimits | null {
  const [signIn, ...rest] = result.stdout.trimStart().split('\n')
  const output = rest.join('\n').trim()
  if (signIn.trim() === SIGNED_OUT) {
    return grokUsageResult('unavailable', 'Not signed in to Grok — run grok login', {
      failureKind: 'missing-credentials'
    })
  }
  if (signIn.trim() !== SIGNED_IN) {
    return null
  }
  // Without the login PATH the lookup can miss the user's Grok, so only a resolved one proves these.
  if (result.environmentResolved && output === NO_CLI) {
    return grokUsageResult('unavailable', null, { failureKind: 'cli-unavailable' })
  }
  if (result.environmentResolved && output === NO_USAGE_COMMAND) {
    return grokUsageResult('unavailable', null, { unsupportedUsage: true })
  }
  if (result.code && !result.timedOut) {
    const failure = `${result.stderr}\n${output}`
    if (PLAN_USAGE_REFUSAL.test(failure) || grokRejectedUsageCommand(failure)) {
      return grokUsageResult('unavailable', null, { unsupportedUsage: true })
    }
  }
  const limits =
    result.code === 0 && !result.timedOut
      ? parseGrokCliUsageStdout(output, { email: null, userId: null })
      : null
  return limits ?? grokUsageResult('error', 'Grok usage request failed')
}

/** Grok usage for the account signed in inside a distro; a stopped distro is never booted. */
async function readWslGrokUsage(
  distro: string,
  signal: AbortSignal
): Promise<ProviderRateLimits | null> {
  const isRunningNow = async (): Promise<boolean> =>
    (await readWslDistroRunningState(distro, { startedAfter: performance.now() })) === 'running'
  // Reading the login PATH starts wsl.exe too.
  if (!peekWslGuestEnvironment(distro) && !(await isRunningNow())) {
    return null
  }
  const result = await runWslProcess({
    script: GROK_WSL_USAGE_SCRIPT,
    distro,
    loginPath: 'preferred',
    env: BACKGROUND_PROBE_NO_INSTALL_ENV,
    timeoutMs: WSL_USAGE_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    signal,
    canStart: isRunningNow
  })
  return parseGrokWslUsage(result)
}

/** A runtime target's Grok reading: a WSL target reads its distro, the host target this computer. */
export async function readGrokUsageForTarget(
  target: RateLimitRuntimeTarget,
  signal: AbortSignal
): Promise<ProviderRateLimits | null> {
  if (target.runtime !== 'wsl') {
    return fetchGrokRateLimits({ signal })
  }
  const distro = target.wslDistro?.trim()
  // Why: an unnamed distro must never fall back to this computer's own Grok sign-in.
  if (!distro) {
    throw new Error('No WSL distro was named for this Grok usage read.')
  }
  return readWslGrokUsage(distro, signal)
}
