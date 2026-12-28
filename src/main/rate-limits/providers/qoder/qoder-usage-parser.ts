import type {
  ProviderRateLimits,
  RateLimitBucket,
  UsageRateLimitMetadata
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'

const MONTHLY_WINDOW_MINUTES = 43_200
const CSI_CURSOR_FORWARD = new RegExp(`${String.fromCharCode(0x1b)}\\[(\\d*)C`, 'g')

export type QoderCreditPool = {
  used: number
  total: number
}

export type ParsedQoderUsage = {
  plan: string | null
  planExpiresAtMs: number | null
  planExpiresDescription: string | null
  planCredits: QoderCreditPool | null
  addOnCredits: QoderCreditPool | null
  orgResourcePackage: QoderCreditPool | null
}

/** Converts cursor-forward escapes to spaces before stripping remaining ANSI sequences. */
export function stripQoderTerminalOutput(raw: string): string {
  const spaced = raw.replace(CSI_CURSOR_FORWARD, (_match, count: string) =>
    ' '.repeat(count ? Math.max(1, Number.parseInt(count, 10)) : 1)
  )
  return stripAnsiEscapeSequences(spaced).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function parseCreditFraction(value: string): QoderCreditPool | null {
  const match = value.match(/([\d,]+(?:\.\d+)?)\s*\/\s*([\d,]+(?:\.\d+)?)/)
  if (!match) {
    return null
  }
  const used = Number.parseFloat(match[1].replace(/,/g, ''))
  const total = Number.parseFloat(match[2].replace(/,/g, ''))
  if (!Number.isFinite(used) || !Number.isFinite(total) || used < 0 || total < 0) {
    return null
  }
  return { used, total }
}

/** Parses Qoder's "Dec 23, 2026 at 00:00:00 GMT+8" or standard date strings to epoch ms. */
export function parseQoderExpiryTimestamp(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed || /^n\/a$/i.test(trimmed)) {
    return null
  }
  // Restore spaces when TUI cursor-positioning collapsed them (e.g. "Dec23,2026at00:00:00GMT+8").
  const normalized = trimmed
    .replace(/([A-Za-z]{3})(\d{1,2}),(\d{4})/g, '$1 $2, $3')
    .replace(/\s*at\s*/i, ' ')
    .replace(/(\d{2}:\d{2}:\d{2})(GMT|UTC)/i, '$1 $2')
    .replace(/GMT([+-]\d{1,2})(?!:\d{2})/i, (_m, offset: string) => {
      const sign = offset[0]
      const hours = offset.slice(1).padStart(2, '0')
      return `${sign}${hours}:00`
    })
    .replace(/GMT([+-]\d{2}:\d{2})/i, '$1')
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function extractFieldValue(lines: string[], labelPattern: RegExp): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    const match = line.match(labelPattern)
    if (match?.[1]?.trim()) {
      return match[1].trim()
    }
  }
  return null
}

/** Parses the rendered `qodercli` interactive `/usage` screen. */
export function parseQoderUsageText(raw: string): ParsedQoderUsage | null {
  const clean = stripQoderTerminalOutput(raw)
  const lines = clean
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  const plan = extractFieldValue(lines, /^Qoder\s*Plan\s*:\s*(.+)$/i)
  const expiresRaw = extractFieldValue(lines, /^Plan\s*Expires\s*At\s*:\s*(.+)$/i)
  const planCreditsRaw = extractFieldValue(lines, /^Plan\s*Credits\s*Used\s*:\s*(.+)$/i)
  const addOnCreditsRaw = extractFieldValue(lines, /^Add-?on\s*Credits\s*Used\s*:\s*(.+)$/i)
  const orgCreditsRaw = extractFieldValue(lines, /^Org\s*Resource\s*Package\s*:\s*(.+)$/i)

  if (!planCreditsRaw && !orgCreditsRaw && !addOnCreditsRaw) {
    return null
  }
  const planCredits = planCreditsRaw ? parseCreditFraction(planCreditsRaw) : null
  const addOnCredits = addOnCreditsRaw ? parseCreditFraction(addOnCreditsRaw) : null
  const orgResourcePackage = orgCreditsRaw ? parseCreditFraction(orgCreditsRaw) : null
  const planExpiresAtMs = expiresRaw ? parseQoderExpiryTimestamp(expiresRaw) : null

  return {
    plan,
    planExpiresAtMs,
    planExpiresDescription: expiresRaw && !/^n\/a$/i.test(expiresRaw) ? expiresRaw : null,
    planCredits,
    addOnCredits,
    orgResourcePackage
  }
}

function formatCreditNumber(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(1)
}

function computeUsedPercent(pool: QoderCreditPool): number {
  return Math.min(100, Math.max(0, Math.round((pool.used / pool.total) * 1000) / 10))
}

function hasUsableCredits(pool: QoderCreditPool | null): pool is QoderCreditPool {
  return pool !== null && pool.total > 0
}

function makeCreditBucket(
  label: string,
  pool: QoderCreditPool,
  resetsAt: number | null,
  resetDescription: string | null
): RateLimitBucket {
  return {
    name: `${label} (${formatCreditNumber(pool.used)} / ${formatCreditNumber(pool.total)})`,
    usedPercent: computeUsedPercent(pool),
    windowMinutes: MONTHLY_WINDOW_MINUTES,
    resetsAt,
    resetDescription
  }
}

export function buildQoderRateLimits(
  parsed: ParsedQoderUsage,
  updatedAt: number,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  const buckets: RateLimitBucket[] = []
  if (hasUsableCredits(parsed.planCredits)) {
    buckets.push(
      makeCreditBucket(
        'Plan Credits',
        parsed.planCredits,
        parsed.planExpiresAtMs,
        parsed.planExpiresDescription
      )
    )
  }
  if (hasUsableCredits(parsed.orgResourcePackage)) {
    buckets.push(
      makeCreditBucket(
        'Shared Credits',
        parsed.orgResourcePackage,
        parsed.planExpiresAtMs,
        parsed.planExpiresDescription
      )
    )
  }
  if (hasUsableCredits(parsed.addOnCredits)) {
    buckets.push(makeCreditBucket('Add-on Credits', parsed.addOnCredits, null, null))
  }
  if (buckets.length === 0) {
    return {
      provider: 'qoder',
      session: null,
      weekly: null,
      updatedAt,
      error: 'Qoder did not report any usable credit limits.',
      status: 'unavailable',
      usageMetadata: {
        source: 'cli',
        attemptedSources: ['cli'],
        ...usageMetadata,
        failureKind: 'usage-unavailable'
      }
    }
  }
  return {
    provider: 'qoder',
    session: null,
    weekly: null,
    buckets,
    planType: parsed.plan,
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      lastSuccessfulSource: 'cli',
      ...usageMetadata
    }
  }
}
