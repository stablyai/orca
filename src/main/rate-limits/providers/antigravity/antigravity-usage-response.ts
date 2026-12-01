import { z } from 'zod'
import type { InitializeResponse } from '../../../acp/generated/acp-protocol.generated'
import type {
  RateLimitBucket,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { stripPoolDirectionSuffix } from '../../../../shared/agent-usage/display/grouped-usage-pool'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { deriveMostConstrainedWindow } from '../../rate-limit-bucket-summary'

const SESSION_WINDOW_MINUTES = 300
const DAILY_WINDOW_MINUTES = 24 * 60
const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60
const MONTHLY_WINDOW_MINUTES = 30 * 24 * 60
const UNTOUCHED_RESET_TOLERANCE_MS = 60_000
const HOUR_WINDOW_PATTERN = /^([1-9]\d?)h$/iu

const AntigravityQuotaCapabilitySchema = lazyZodSchema(() =>
  z.object({
    antigravity: z.object({ quota: z.literal(true) })
  })
)

const AntigravityAcpQuotaBucketSchema = lazyZodSchema(() =>
  z.looseObject({
    bucketId: z.string().optional(),
    displayName: z.string().optional(),
    description: z.string().optional(),
    window: z.string().optional(),
    remainingFraction: z.number().optional(),
    remainingAmount: z.number().optional(),
    disabled: z.boolean().optional(),
    resetTime: z.string().optional()
  })
)

const AntigravityAcpQuotaGroupSchema = lazyZodSchema(() =>
  z.looseObject({
    displayName: z.string().optional(),
    description: z.string().optional(),
    buckets: z.array(AntigravityAcpQuotaBucketSchema).optional()
  })
)

const AntigravityAcpQuotaResponseSchema = lazyZodSchema(() =>
  z.looseObject({
    supported: z.boolean(),
    checkedAt: z.string().optional(),
    description: z.string().optional(),
    groups: z.array(AntigravityAcpQuotaGroupSchema)
  })
)

type AcpQuotaBucket = z.infer<typeof AntigravityAcpQuotaBucketSchema>
type AcpQuotaGroup = z.infer<typeof AntigravityAcpQuotaGroupSchema>

export type AntigravityUsageBucket = RateLimitBucket & {
  /** Stable agy bucket id, such as gemini-weekly or 3p-5h. */
  id: string
}

export type AntigravityAcpQuotaReading =
  | {
      supported: false
      checkedAtMs: number
      description: string | null
    }
  | {
      supported: true
      checkedAtMs: number
      session: RateLimitWindow | null
      weekly: RateLimitWindow | null
      monthly: RateLimitWindow | null
      buckets: AntigravityUsageBucket[]
      description: string | null
    }

/** Whether the ACP server advertises `_antigravity/quota` support via `agentCapabilities._meta.antigravity.quota`. */
export function antigravitySupportsAcpQuota(initialized: InitializeResponse): boolean {
  return AntigravityQuotaCapabilitySchema.safeParse(initialized.agentCapabilities?._meta).success
}

function readTrimmedString(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : null
}

function parsePositiveTimestampMs(value: string | undefined): number | null {
  const text = readTrimmedString(value)
  if (!text) {
    return null
  }
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** Unknown windows retain named buckets without being relabelled as weekly/session. */
function windowMinutesFor(window: string | null): number {
  const normalized = window?.toLowerCase() ?? ''
  if (normalized === 'weekly') {
    return WEEKLY_WINDOW_MINUTES
  }
  if (normalized === 'monthly') {
    return MONTHLY_WINDOW_MINUTES
  }
  if (normalized === 'daily') {
    return DAILY_WINDOW_MINUTES
  }
  const hourMatch = HOUR_WINDOW_PATTERN.exec(normalized)
  if (hourMatch !== null) {
    return Number(hourMatch[1]) * 60
  }
  return 0
}

function remainingFractionToUsedPercent(remainingFraction: number): number {
  const clamped = Math.max(0, Math.min(1, remainingFraction))
  const rounded = Math.round((1 - clamped) * 100)
  // Never round a still-positive remaining fraction up to 100% (exhausted).
  return clamped > 0 && rounded >= 100 ? 99 : Math.max(0, Math.min(100, rounded))
}

function parseBucketResetAt(
  bucket: AcpQuotaBucket,
  windowMinutes: number,
  referenceMs: number
): number | null {
  const resetMs = parsePositiveTimestampMs(bucket.resetTime)
  if (resetMs === null) {
    return null
  }
  // Untouched rolling windows can report a full-window reset before any usage starts the clock.
  const untouched =
    bucket.remainingFraction !== undefined &&
    bucket.remainingFraction >= 1 &&
    !readTrimmedString(bucket.description) &&
    windowMinutes > 0 &&
    Number.isFinite(referenceMs) &&
    Math.abs(resetMs - referenceMs - windowMinutes * 60_000) <= UNTOUCHED_RESET_TOLERANCE_MS
  return untouched ? null : resetMs
}

/** Group names distinguish identical quota labels; append bucket names only for multiple windows. */
function formatBucketName(groupName: string, bucketName: string | null, siblings: number): string {
  const label = stripPoolDirectionSuffix(bucketName)
  if (siblings <= 1 || !label) {
    return groupName
  }
  return `${groupName} · ${label}`
}

function parseBucket(
  raw: AcpQuotaBucket,
  group: AcpQuotaGroup,
  siblings: number,
  referenceMs: number
): AntigravityUsageBucket | null {
  // Disabled means unmetered; drawing it as unused could invent headroom beside an exhausted pool (#22511).
  if (raw.disabled === true) {
    return null
  }
  const id = readTrimmedString(raw.bucketId)
  const fraction = raw.remainingFraction
  if (!id || typeof fraction !== 'number' || !Number.isFinite(fraction)) {
    return null
  }
  const windowName = readTrimmedString(raw.displayName)
  const groupName = readTrimmedString(group.displayName) ?? windowName ?? id
  const windowMinutes = windowMinutesFor(readTrimmedString(raw.window))
  return {
    id,
    name: formatBucketName(groupName, windowName, siblings),
    // Structured fields let renderers label without parsing display names.
    group: groupName,
    ...(windowName ? { windowName } : {}),
    usedPercent: remainingFractionToUsedPercent(fraction),
    // Preserve unknown-window quota as a named bucket; RateLimitWindow requires numeric duration.
    windowMinutes,
    resetsAt: parseBucketResetAt(raw, windowMinutes, referenceMs),
    resetDescription: null
  }
}

function parseGroups(
  groups: readonly AcpQuotaGroup[],
  referenceMs: number
): AntigravityUsageBucket[] {
  const bucketsById = new Map<string, AntigravityUsageBucket>()
  for (const group of groups) {
    const enabled = (group.buckets ?? []).filter((bucket) => bucket.disabled !== true)
    for (const bucket of enabled) {
      const parsed = parseBucket(bucket, group, enabled.length, referenceMs)
      if (parsed) {
        bucketsById.set(parsed.id, parsed)
      }
    }
  }
  return [...bucketsById.values()]
}

/** Null means the `_antigravity/quota` payload was malformed, distinct from an empty or unsupported reply. */
export function parseAntigravityAcpQuotaResponse(
  value: unknown,
  fallbackCheckedAtMs: number
): AntigravityAcpQuotaReading | null {
  const parsed = AntigravityAcpQuotaResponseSchema.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const data = parsed.data
  const checkedAtMs = parsePositiveTimestampMs(data.checkedAt) ?? fallbackCheckedAtMs
  const description = readTrimmedString(data.description)
  if (!data.supported) {
    return { supported: false, checkedAtMs, description }
  }
  const buckets = parseGroups(data.groups, checkedAtMs)
  const windowsOf = (minutes: number): AntigravityUsageBucket[] =>
    buckets.filter((bucket) => bucket.windowMinutes === minutes)
  return {
    supported: true,
    checkedAtMs,
    session: deriveMostConstrainedWindow(windowsOf(SESSION_WINDOW_MINUTES)),
    weekly: deriveMostConstrainedWindow(windowsOf(WEEKLY_WINDOW_MINUTES)),
    monthly: deriveMostConstrainedWindow(windowsOf(MONTHLY_WINDOW_MINUTES)),
    buckets,
    description
  }
}
