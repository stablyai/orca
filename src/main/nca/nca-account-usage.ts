import { ncaAppServerEnv } from './nca-app-server-env'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { NCA_MACOS_CLI } from '../../shared/agent-launch/catalog/nca'
import type { NcaPlan, NcaUsageSnapshot, NcaUsedAmount } from '../../shared/agent-usage/nca-usage'

function object(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {}
}

function nonnegative(raw: unknown): number | undefined {
  const number = typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : undefined
}

function ready(value: unknown): unknown {
  const section = object(value)
  return section.state === 'ready' ? section.data : undefined
}

function date(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined
}

function tokenTotal(raw: unknown): number | undefined {
  const entries = ready(raw)
  if (!Array.isArray(entries) || !entries.length) {
    return undefined
  }
  let total = 0
  for (const row of entries) {
    const input = nonnegative(object(row).input)
    const output = nonnegative(object(row).output)
    if (
      input === undefined ||
      output === undefined ||
      !Number.isSafeInteger(input) ||
      !Number.isSafeInteger(output)
    ) {
      return undefined
    }
    total += input + output
  }
  return Number.isSafeInteger(total) ? total : undefined
}

function quotaAmounts(plan: NcaPlan, quota: unknown): NcaUsedAmount[] {
  const data = ready(quota)
  const agentUsage = object(object(data).usage)
  const rows = plan === 'AP' ? agentUsage.windows : data
  if (!Array.isArray(rows)) {
    return []
  }
  const amounts: NcaUsedAmount[] = []
  for (const item of rows) {
    const row = object(item)
    const amount = nonnegative(row.used)
    const currency = plan === 'AP' ? agentUsage.currency : row.currency
    if (amount === undefined || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
      continue
    }
    const rawPeriod = plan === 'AP' ? row.level : row.period
    const period =
      typeof rawPeriod === 'string' && /^[a-z_0-9-]{1,32}$/.test(rawPeriod) ? rawPeriod : ''
    amounts.push({ plan, unit: 'quota', amount, currency, period })
  }
  return amounts
}

/** Use one account snapshot. Windows overlap and can have unrelated currencies. */
export function ncaAccountTotals(
  auth: unknown,
  payload: unknown,
  updatedAt: number
): NcaUsageSnapshot {
  const signedIn = object(auth).authenticated
  const unavailable: NcaUsageSnapshot = {
    status: signedIn === false ? 'signed-out' : 'unavailable',
    updatedAt,
    amounts: []
  }
  const profile = object(payload)
  if (signedIn !== true || profile.state !== 'ready') {
    return unavailable
  }
  const amounts: NcaUsedAmount[] = []
  const activity = object(profile.activity)
  for (const plan of ['AP', 'TP'] as const) {
    const section = object(plan === 'AP' ? profile.agent : profile.team)
    const quotas = quotaAmounts(plan, section.quota)
    if (quotas.length) {
      amounts.push(...quotas)
      continue
    }
    const amount = tokenTotal(section.usage)
    if (amount !== undefined) {
      amounts.push({
        plan,
        unit: 'tokens',
        amount,
        start: date(activity.start_date),
        end: date(activity.end_date)
      })
    }
  }
  return amounts.length ? { status: 'ok', updatedAt, amounts } : unavailable
}

const input = `${[
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'orca', version: '1.0.0' } } },
  { method: 'initialized', params: {} },
  { id: 2, method: 'nca/ark/auth/status', params: {} },
  { id: 3, method: 'nca/codingPlan/usage/read', params: {} }
]
  .map((request) => JSON.stringify(request))
  .join('\n')}\n`

async function queryAccount(): Promise<NcaUsageSnapshot> {
  const env = ncaAppServerEnv()
  const result = await runProcess({
    program: NCA_MACOS_CLI,
    args: ['app-server', '--listen', 'stdio://'],
    cwd: homedir(),
    env,
    input,
    timeoutMs: 15_000,
    maxOutputBytes: 1024 * 1024,
    killOnOutputLimit: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated || result.signal) {
    return ncaAccountTotals(null, null, Date.now())
  }
  let auth: unknown
  let payload: unknown
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) {
      continue
    }
    const frame = object(JSON.parse(line))
    if (frame.id === 2) {
      auth = frame.result
    }
    if (frame.id === 3) {
      payload = frame.result
    }
  }
  return ncaAccountTotals(auth, payload, Date.now())
}

let pending: Promise<NcaUsageSnapshot> | undefined

export function readNcaAccountUsage(): Promise<NcaUsageSnapshot> {
  pending ??= queryAccount()
    .catch(() => ncaAccountTotals(null, null, Date.now()))
    .finally(() => {
      pending = undefined
    })
  return pending
}
