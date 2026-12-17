import { shouldRetrySystemProxyConnectionFailure } from '../../../network/system-proxy-pac-rules'
import { stderrShowsInteractiveSignIn } from './antigravity-usage-error'
import { parseAntigravityUsageStdout, stdoutShowsModelTurn } from './antigravity-usage-response'

// Warm agy /usage reads take ~2.1–2.6s; skip failover spawns that cannot finish before the deadline.
const MIN_PROXY_FAILOVER_REMAINING_MS = 3_000

export type AntigravityVersionProbeResult = {
  code: number | null
  signal?: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  environmentResolved?: boolean
  proxyError?: string
  sawModelTurn?: boolean
}

export function emptyAntigravityProbeResult(
  overrides: Partial<AntigravityVersionProbeResult> = {}
): AntigravityVersionProbeResult {
  return { code: null, signal: null, stdout: '', stderr: '', timedOut: false, ...overrides }
}

export async function runAntigravityUsageAttempts<TEnv>(options: {
  attempts: readonly TEnv[]
  deadline: number
  now: () => number
  signal?: AbortSignal
  runAttempt: (attemptEnv: TEnv, remainingMs: number) => Promise<AntigravityVersionProbeResult>
}): Promise<AntigravityVersionProbeResult> {
  const { attempts, deadline, now, signal, runAttempt } = options
  let result = emptyAntigravityProbeResult({ timedOut: true })
  let sawModelTurn = false
  for (const [index, attemptEnv] of attempts.entries()) {
    const remainingMs = deadline - now()
    if (index === 0 ? remainingMs <= 0 : remainingMs < MIN_PROXY_FAILOVER_REMAINING_MS) {
      break
    }
    result = await runAttempt(attemptEnv, remainingMs)
    sawModelTurn ||= stdoutShowsModelTurn(result.stdout)
    const done =
      index + 1 === attempts.length ||
      signal?.aborted ||
      result.timedOut ||
      result.code === 0 ||
      sawModelTurn ||
      parseAntigravityUsageStdout(result.stdout) !== null ||
      stderrShowsInteractiveSignIn(result.stderr) ||
      !shouldRetrySystemProxyConnectionFailure(`${result.stdout}\n${result.stderr}`)
    if (done) {
      break
    }
  }
  return sawModelTurn ? { ...result, sawModelTurn: true } : result
}
