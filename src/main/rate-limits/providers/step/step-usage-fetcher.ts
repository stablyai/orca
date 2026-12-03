import { runProcess } from '@orca/process-host'
import { createHash } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

const USAGE_URLS = {
  step_plan: 'https://api.stepfun.com/step_plan/v1/usage',
  step_plan_oversea: 'https://api.stepfun.ai/step_plan/v1/usage'
} as const

type StepPlanProfile = keyof typeof USAGE_URLS

async function readPlanLogin(
  path: string
): Promise<{ profile: StepPlanProfile; revision: string } | null> {
  try {
    const source = await readFile(path, 'utf8')
    const profile = record(JSON.parse(source))?.profile
    if (profile === 'step_plan' || profile === 'step_plan_oversea') {
      return { profile, revision: createHash('sha256').update(source).digest('hex') }
    }
  } catch {
    // The CLI may be signed out or updating its credential file.
  }
  return null
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function isOAuthCheck(stdout: string): boolean {
  try {
    return record(JSON.parse(stdout))?.authType === 'oauth'
  } catch {
    return false
  }
}

function readWindow(
  data: Record<string, unknown> | null,
  windowMinutes: number
): RateLimitWindow | null {
  const percent = data?.used_percent
  if (
    data?.limited === false ||
    typeof percent !== 'number' ||
    !Number.isFinite(percent) ||
    percent < 0 ||
    percent > 100
  ) {
    return null
  }
  const reset = data?.resets_at_ms ?? data?.expires_at_ms
  return {
    usedPercent: percent,
    windowMinutes,
    resetsAt: typeof reset === 'number' && Number.isSafeInteger(reset) && reset > 0 ? reset : null,
    resetDescription: null
  }
}

function result(
  status: ProviderRateLimits['status'],
  error: string | null = null,
  failureKind?: UsageRateLimitFailureKind
): ProviderRateLimits {
  return {
    provider: 'step',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    status,
    error,
    usageMetadata: { source: 'oauth', failureKind }
  }
}

export function parseStepPlanUsage(payload: unknown): ProviderRateLimits {
  const snapshot = record(payload)
  const quota = record(snapshot?.quota)
  const family = record(snapshot?.plan)?.family
  if (
    snapshot?.schema_version !== 1 ||
    snapshot.scope !== 'personal_account' ||
    !quota ||
    !Array.isArray(quota.windows)
  ) {
    return result('error', 'Step Plan returned an invalid usage response', 'parse')
  }
  if (family === 'none') {
    return result('unavailable', 'No active Step Plan subscription', 'no-subscription')
  }
  if (family === 'coding') {
    const windows = quota.windows.map(record)
    const session = readWindow(windows.find((window) => window?.id === 'five_hour') ?? null, 300)
    const weekly = readWindow(windows.find((window) => window?.id === 'weekly') ?? null, 10_080)
    if (session || weekly) {
      return { ...result('ok'), session, weekly }
    }
  }
  if (family === 'token' && Array.isArray(quota.credit_buckets)) {
    const buckets = quota.credit_buckets.flatMap((entry) => {
      const bucket = record(entry)
      const kind = bucket?.type
      const window = readWindow(bucket, 0)
      if (!window || (kind !== 'subscription' && kind !== 'topup')) {
        return []
      }
      return [
        { ...window, name: kind === 'subscription' ? 'Subscription credits' : 'Top-up credits' }
      ]
    })
    if (buckets.length > 0) {
      return { ...result('ok'), buckets }
    }
  }
  return result('unavailable', 'Step Plan has no usage figures for this plan', 'usage-unavailable')
}

export async function fetchStepRateLimits(signal: AbortSignal): Promise<ProviderRateLimits | null> {
  if (signal.aborted || process.env.STEP_API_KEY?.trim()) {
    return null
  }
  const directory = join(homedir(), '.stepcode')
  const loginPath = join(directory, 'step-login.json')
  const login = await readPlanLogin(loginPath)
  if (!login || signal.aborted) {
    return null
  }

  try {
    const bundledCli = join(directory, 'bin', process.platform === 'win32' ? 'step.exe' : 'step')
    const program = await access(bundledCli).then(
      () => bundledCli,
      () => 'step'
    )
    const cli = { program, maxOutputBytes: 16 * 1024, timeoutMs: 12_000, signal }
    const check = await runProcess({
      ...cli,
      args: ['auth', 'check', '--provider', 'step', '--json', '--no-refresh']
    }).catch(() => null)
    // A model API key can coexist with a saved Plan profile. Only the OAuth credential is eligible.
    if (!check || check.outputTruncated || !isOAuthCheck(check.stdout)) {
      return null
    }
    const auth = await runProcess({
      ...cli,
      args: ['auth', 'print-bearer-token', '--provider', 'step', '--min-expiry', '60s']
    })
    const bearer = auth.stdout.trim()
    if (auth.code !== 0 || auth.outputTruncated || !bearer || /\s/.test(bearer)) {
      return result('error', 'Step Code could not provide a plan credential', 'missing-credentials')
    }
    if (signal.aborted || (await readPlanLogin(loginPath))?.revision !== login.revision) {
      return null
    }
    const response = await fetch(USAGE_URLS[login.profile], {
      headers: { Authorization: `Bearer ${bearer}` },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)])
    })
    if ((await readPlanLogin(loginPath))?.revision !== login.revision || signal.aborted) {
      await cancelUnreadResponseBody(response)
      return null
    }
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      const failureKind =
        response.status === 401
          ? 'stale-token'
          : response.status === 403
            ? 'missing-scope'
            : response.status === 429
              ? 'rate-limited'
              : 'server'
      return result('error', `Step Plan usage returned HTTP ${response.status}`, failureKind)
    }
    const parsed = await response
      .json()
      .then(parseStepPlanUsage, () =>
        result('error', 'Step Plan returned an invalid usage response', 'parse')
      )
    return signal.aborted || (await readPlanLogin(loginPath))?.revision !== login.revision
      ? null
      : parsed
  } catch {
    // Avoid forwarding subprocess diagnostics: stdout and stderr may contain credentials.
    return signal.aborted ? null : result('error', 'Could not read Step Plan usage', 'network')
  }
}
