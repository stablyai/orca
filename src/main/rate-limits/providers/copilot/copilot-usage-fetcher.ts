import { tmpdir } from 'node:os'
import { runProcess } from '@orca/process-host'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { readCopilotCliUser, type CopilotCliUserRead } from './copilot-cli-user-cache'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { mapCopilotUsagePayload, type CopilotUsageMapping } from './copilot-usage-mapping'

const COPILOT_USAGE_ARGS = ['api', '/copilot_internal/user'] as const
const COPILOT_USAGE_TIMEOUT_MS = 10_000
const COPILOT_MAX_OUTPUT_BYTES = 256 * 1024

export type FetchCopilotRateLimitsOptions = {
  signal?: AbortSignal
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveCwd?: () => string
  platform?: NodeJS.Platform
  now?: () => number
  readUser?: () => Promise<CopilotCliUserRead | null>
}

function failure(
  status: 'unavailable' | 'error',
  failureKind: UsageRateLimitFailureKind,
  error: string,
  updatedAt: number,
  attemptedLogin: string | null,
  planType?: string | null
): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    updatedAt,
    error,
    status,
    ...(planType ? { planType } : {}),
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind,
      // The CLI login this attempt used. Omit it when config.json named none, so a later
      // failure can still keep the previous allowance.
      ...(attemptedLogin ? { copilotLogin: attemptedLogin } : {})
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readPayloadLogin(payload: unknown): string | null {
  if (!isRecord(payload) || !('login' in payload)) {
    return null
  }
  const login = payload.login
  return typeof login === 'string' && login.trim() ? login : null
}

/** A reset that has already arrived is not a current allowance. A missing reset stays current. */
function currentMapping(
  mapped: CopilotUsageMapping | null,
  nowMs: number
): CopilotUsageMapping | null {
  if (!mapped) {
    return null
  }
  const buckets = mapped.buckets.filter(
    (bucket) => typeof bucket.resetsAt !== 'number' || bucket.resetsAt > nowMs
  )
  return buckets.length > 0 ? { ...mapped, buckets } : null
}

function hasAic(mapped: CopilotUsageMapping): boolean {
  return mapped.buckets.some((bucket) => bucket.name === COPILOT_AIC_BUCKET_NAME)
}

/** Configured CLI login vs a gh payload that names some other account. An unnamed gh login is not a conflict. */
function ghLoginConflicts(configLogin: string | null, ghLogin: string | null): boolean {
  return Boolean(configLogin && ghLogin && configLogin !== ghLogin)
}

function limitsFromMapping(
  mapped: CopilotUsageMapping | null,
  updatedAt: number,
  login: string | null
): ProviderRateLimits | null {
  if (!mapped || mapped.buckets.length === 0) {
    return null
  }
  const primary =
    mapped.buckets.find((bucket) => bucket.name === COPILOT_AIC_BUCKET_NAME) ?? mapped.buckets[0]
  return {
    provider: 'copilot',
    session: primary
      ? {
          usedPercent: primary.usedPercent,
          windowMinutes: primary.windowMinutes,
          resetsAt: primary.resetsAt,
          resetDescription: primary.resetDescription
        }
      : null,
    weekly: null,
    buckets: mapped.buckets,
    planType: mapped.planType,
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], copilotLogin: login }
  }
}

function looksUnauthenticated(stderr: string, stdout: string): boolean {
  const text = `${stderr}\n${stdout}`
  return /gh auth login|\bHTTP\/?\s*40[13]\b|\bunauthori[sz]ed\b|\bnot logged in\b|\bauthentication\b/i.test(
    text
  )
}

/** Prefer the Copilot CLI account. `gh` is only the fallback and can be a different login. */
export async function fetchCopilotRateLimits(
  options: FetchCopilotRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  const run = options.runCommand ?? runProcess
  const resolve = options.resolveCommand ?? resolveCommandOnLocalPath
  const resolveEnvironment = options.resolveEnvironment ?? (() => hostShellEnvironment())
  let attemptedLogin: string | null = null
  const fail = (
    status: 'unavailable' | 'error',
    failureKind: UsageRateLimitFailureKind,
    error: string,
    planType?: string | null
  ): ProviderRateLimits => failure(status, failureKind, error, now(), attemptedLogin, planType)
  const noAllowance = (): ProviderRateLimits =>
    fail('unavailable', 'usage-unavailable', 'Copilot reported no usage allowance for this account')
  // Assigned once the cache is read. A throw before that has nothing current to keep.
  let cachedLimitsNow = (): ProviderRateLimits | null => null

  try {
    if (options.signal?.aborted) {
      return fail('error', 'usage-unavailable', 'Copilot usage refresh was cancelled.')
    }
    const cached = await (options.readUser ?? readCopilotCliUser)()
    // The read can outlast the caller. A current AIC hit below must not hide that cancellation.
    if (options.signal?.aborted) {
      return fail('error', 'usage-unavailable', 'Copilot usage refresh was cancelled.')
    }
    if (cached?.configRead === 'read-error' || cached?.configRead === 'parse-error') {
      return fail(
        'error',
        'usage-unavailable',
        cached.configRead === 'parse-error'
          ? 'Copilot config.json could not be parsed'
          : 'Copilot config.json could not be read'
      )
    }
    attemptedLogin = cached?.configLogin ?? null
    const observedAt =
      typeof cached?.retrievedAt === 'number' && Number.isFinite(cached.retrievedAt)
        ? cached.retrievedAt
        : null
    // No stored time is not this poll. Expiry still uses the poll clock, so a window that
    // reset after the cache was written does not stay current.
    const login = readPayloadLogin(cached?.payload)
    const cachedMapped =
      cached?.payload != null && observedAt !== null ? mapCopilotUsagePayload(cached.payload) : null
    const cachedCurrent = currentMapping(cachedMapped, now())
    // Chat or completions alone are not the chip's AIC reading, so they do not skip gh.
    if (cachedCurrent && observedAt !== null && hasAic(cachedCurrent)) {
      const hit = limitsFromMapping(cachedCurrent, observedAt, login)
      if (hit) {
        return hit
      }
    }
    // Resolve and gh can outlast a reset. Rebuild the fallback when it is returned.
    cachedLimitsNow = (): ProviderRateLimits | null => {
      if (observedAt === null) {
        return null
      }
      return limitsFromMapping(currentMapping(cachedMapped, now()), observedAt, login)
    }
    const env = await resolveEnvironment()
    const program = await resolve('gh', {
      platform: options.platform ?? process.platform,
      env
    })
    if (options.signal?.aborted) {
      return fail('error', 'usage-unavailable', 'Copilot usage refresh was cancelled.')
    }
    if (!program) {
      return (
        cachedLimitsNow() ??
        fail(
          'unavailable',
          'cli-unavailable',
          'Copilot usage is unavailable. GitHub CLI (`gh`) was not found on this machine.'
        )
      )
    }
    const result = await run({
      program,
      args: COPILOT_USAGE_ARGS,
      env,
      // tmpdir already exists. The sync probe helper would mark this fetch as main-thread blocking.
      cwd: options.resolveCwd?.() ?? tmpdir(),
      timeoutMs: COPILOT_USAGE_TIMEOUT_MS,
      maxOutputBytes: COPILOT_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
    if (options.signal?.aborted) {
      return fail('error', 'usage-unavailable', 'Copilot usage refresh was cancelled.')
    }
    if (result.timedOut || result.signal !== null) {
      return cachedLimitsNow() ?? fail('error', 'network', 'Copilot usage request timed out')
    }
    if (result.code !== 0) {
      const kept = cachedLimitsNow()
      return kept
        ? kept
        : looksUnauthenticated(result.stderr, result.stdout)
          ? fail(
              'unavailable',
              'missing-credentials',
              'Not signed in to GitHub — run `gh auth login`'
            )
          : fail('error', 'server', 'Copilot usage request failed')
    }
    let payload: unknown
    try {
      payload = JSON.parse(result.stdout)
    } catch (error) {
      return (
        cachedLimitsNow() ??
        fail(
          'error',
          classifyThrownUsageRequestError(error),
          'Copilot usage response could not be parsed'
        )
      )
    }
    const ghLogin = readPayloadLogin(payload)
    const ghLimits = limitsFromMapping(
      currentMapping(mapCopilotUsagePayload(payload), now()),
      now(),
      ghLogin
    )
    // gh can be a different GitHub account. Do not show that allowance on the configured CLI login.
    if (ghLoginConflicts(attemptedLogin, ghLogin)) {
      return cachedLimitsNow() ?? noAllowance()
    }
    return ghLimits ?? cachedLimitsNow() ?? noAllowance()
  } catch (error) {
    // A cancelled refresh stays a cancellation. Any other throw uses the same expiry check as a failed exit.
    if (options.signal?.aborted) {
      return fail('error', 'usage-unavailable', 'Copilot usage refresh was cancelled.')
    }
    return (
      cachedLimitsNow() ??
      fail('error', classifyThrownUsageRequestError(error), 'Copilot usage request failed')
    )
  }
}
