import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { stripPoolDirectionSuffix } from '#shared/agent-usage/display/grouped-usage-pool'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { deriveMostConstrainedWindow } from '../../rate-limit-bucket-summary'
import { isRecord } from '#shared/validation/record'

/** Parse command.data from agy print envelopes (verified 1.2.11); response text rounds fractions and loses ids/disabled flags. */

// agy names windows; Orca maps them to minutes.
const WEEKLY_WINDOW_MINUTES = 10_080
const SESSION_WINDOW_MINUTES = 300

export type AntigravityUsageBucket = RateLimitBucket & {
  /** Stable agy id, such as gemini-weekly or 3p-5h. */
  id: string
}

export type AntigravityUsageReading = {
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  buckets: AntigravityUsageBucket[]
  /** Managed-account group notes shown when agy reports groups without buckets. */
  emptyQuotaNote: string | null
}

export function projectAntigravityUsageLimits(
  reading: AntigravityUsageReading,
  updatedAt: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: reading.session,
    weekly: reading.weekly,
    buckets: reading.buckets,
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      lastSuccessfulSource: 'cli',
      credentialSource: 'antigravity-cli'
    }
  }
}

type RawBucket = {
  id?: unknown
  name?: unknown
  window?: unknown
  remaining_fraction?: unknown
  reset_time?: unknown
  disabled?: unknown
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Unknown windows retain named buckets without being relabelled as weekly/session. */
function windowMinutesFor(window: string | null): number | null {
  if (window === 'weekly') {
    return WEEKLY_WINDOW_MINUTES
  }
  if (window === '5h') {
    return SESSION_WINDOW_MINUTES
  }
  return null
}

function parseResetsAt(value: unknown): number | null {
  const text = readString(value)
  if (!text) {
    return null
  }
  const parsed = new Date(text).getTime()
  // agy sends a zero-value timestamp (1970-01-01) for windows with no reset scheduled.
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** Group names distinguish identical quota labels; append bucket names only for multiple windows. */
function formatBucketName(groupName: string, bucketName: string | null, siblings: number): string {
  const label = stripPoolDirectionSuffix(bucketName)
  if (siblings <= 1 || !label) {
    return groupName
  }
  return `${groupName} · ${label}`
}

function buildBucket(
  id: string,
  groupName: string,
  windowName: string | null,
  usedPercent: number,
  windowMinutes: number,
  resetsAt: number | null
): AntigravityUsageBucket {
  return {
    id,
    name: groupName,
    // Structured fields let renderers label without parsing display names.
    group: groupName,
    ...(windowName ? { windowName } : {}),
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  }
}

function parseEnabledBucket(raw: RawBucket, groupName: string): AntigravityUsageBucket | null {
  const id = readString(raw.id)
  const fraction = raw.remaining_fraction
  if (!id || typeof fraction !== 'number' || !Number.isFinite(fraction) || raw.disabled === true) {
    return null
  }
  return buildBucket(
    id,
    groupName,
    readString(raw.name),
    Math.min(100, Math.max(0, Math.round((1 - fraction) * 100))),
    // Preserve unknown-window quota as a named bucket; RateLimitWindow requires numeric duration.
    windowMinutesFor(readString(raw.window)) ?? 0,
    parseResetsAt(raw.reset_time)
  )
}

function parseDisabledSessionBucket(
  raw: RawBucket,
  groupName: string,
  exhaustedWeekly: AntigravityUsageBucket
): AntigravityUsageBucket | null {
  const id = readString(raw.id)
  const fraction = raw.remaining_fraction
  const hasFraction = fraction !== undefined && fraction !== null
  if (
    !id ||
    raw.disabled !== true ||
    windowMinutesFor(readString(raw.window)) !== SESSION_WINDOW_MINUTES ||
    (hasFraction && (typeof fraction !== 'number' || !Number.isFinite(fraction)))
  ) {
    return null
  }
  return buildBucket(
    id,
    groupName,
    readString(raw.name),
    100,
    SESSION_WINDOW_MINUTES,
    exhaustedWeekly.resetsAt
  )
}

function findExhaustedWeekly(
  entries: readonly { bucket: AntigravityUsageBucket | null }[]
): AntigravityUsageBucket | null {
  let exhausted: AntigravityUsageBucket | null = null
  for (const { bucket } of entries) {
    if (!bucket || bucket.windowMinutes !== WEEKLY_WINDOW_MINUTES || bucket.usedPercent < 100) {
      continue
    }
    if (
      !exhausted ||
      (bucket.resetsAt !== null &&
        (exhausted.resetsAt === null || bucket.resetsAt > exhausted.resetsAt))
    ) {
      exhausted = bucket
    }
  }
  return exhausted
}

function parseGroups(groups: unknown[]): AntigravityUsageBucket[] {
  const parsed: AntigravityUsageBucket[] = []
  for (const group of groups) {
    if (!isRecord(group)) {
      continue
    }
    const groupName = readString(group.name)
    const rawBuckets = Array.isArray(group.buckets) ? group.buckets : []
    if (!groupName) {
      continue
    }
    const records = rawBuckets.filter(isRecord)
    const entries = records.map((raw) => ({ raw, bucket: parseEnabledBucket(raw, groupName) }))
    // agy marks a group's 5h bucket disabled while its weekly cap is spent (#22511, #56466);
    // keep it spent until the weekly reset so cached readings keep 5h after weekly resets.
    const exhaustedWeekly = findExhaustedWeekly(entries)
    let hasSession = entries.some(({ bucket }) => bucket?.windowMinutes === SESSION_WINDOW_MINUTES)
    const groupBuckets: AntigravityUsageBucket[] = []
    for (const { raw, bucket } of entries) {
      if (bucket) {
        groupBuckets.push(bucket)
      } else if (exhaustedWeekly && !hasSession) {
        const disabledSession = parseDisabledSessionBucket(raw, groupName, exhaustedWeekly)
        if (disabledSession) {
          groupBuckets.push(disabledSession)
          hasSession = true
        }
      }
    }
    const siblings = groupBuckets.length
    for (const bucket of groupBuckets) {
      bucket.name = formatBucketName(groupName, bucket.windowName ?? null, siblings)
      parsed.push(bucket)
    }
  }
  return parsed
}

function readEmptyGroupDescriptions(groups: unknown[]): string | null {
  const descriptions: string[] = []
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets) || group.buckets.length !== 0) {
      return null
    }
    const name = readString(group.name)?.trim()
    const description = readString(group.description)?.trim()
    if (!name || !description) {
      return null
    }
    descriptions.push(`${name}: ${description}`)
  }
  return descriptions.length > 0 ? descriptions.join(' ') : null
}

export function summarizeAntigravityBuckets(
  buckets: readonly RateLimitBucket[]
): Pick<AntigravityUsageReading, 'session' | 'weekly'> {
  const summaryBuckets = selectAntigravitySummaryBuckets(buckets)
  const windowsOf = (minutes: number): RateLimitBucket[] =>
    summaryBuckets.filter((bucket) => bucket.windowMinutes === minutes)
  return {
    session: deriveMostConstrainedWindow(windowsOf(SESSION_WINDOW_MINUTES)),
    weekly: deriveMostConstrainedWindow(windowsOf(WEEKLY_WINDOW_MINUTES))
  }
}

/** Null means no valid usage reply, distinct from a successful empty quota payload. */
export function parseAntigravityUsageEnvelope(value: unknown): AntigravityUsageReading | null {
  if (!isRecord(value)) {
    return null
  }
  if (readString(value.status) !== 'SUCCESS') {
    return null
  }
  const command = value.command
  if (!isRecord(command)) {
    return null
  }
  // /quota aliases /usage; both answer as usage, proving this is a quota reply.
  if (readString(command.name) !== 'usage') {
    return null
  }
  const data = command.data
  if (!isRecord(data) || !Array.isArray(data.groups)) {
    return null
  }
  const buckets = parseGroups(data.groups)
  const emptyQuotaNote = buckets.length === 0 ? readEmptyGroupDescriptions(data.groups) : null
  if (data.groups.length > 0 && buckets.length === 0 && !emptyQuotaNote) {
    return null
  }
  return { ...summarizeAntigravityBuckets(buckets), buckets, emptyQuotaNote }
}

/** Allow CLI log noise around the JSON envelope. */
function findInStdoutEnvelopes<T>(stdout: string, read: (value: unknown) => T | null): T | null {
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) {
      continue
    }
    try {
      const found = read(JSON.parse(trimmed))
      if (found !== null) {
        return found
      }
    } catch {
      continue
    }
  }
  return null
}

export function parseAntigravityUsageStdout(stdout: string): AntigravityUsageReading | null {
  return findInStdoutEnvelopes(stdout, (value) => parseAntigravityUsageEnvelope(value))
}

/** agy's own error text from a `{"status":"ERROR","error":…}` print envelope. */
export function readAntigravityErrorEnvelope(stdout: string): string | null {
  return findInStdoutEnvelopes(stdout, (value) =>
    isRecord(value) && readString(value.status) === 'ERROR' ? readString(value.error) : null
  )
}

/** Unknown slash commands can become billed model prompts; conversation/turn evidence must stop future polling. */
export function didRunModelTurn(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  const turns = value.num_turns
  if (typeof turns === 'number' && turns > 0) {
    return true
  }
  // Older agy builds (e.g. 1.3.3 on Windows) misroute /usage as a prompt that auto-denies tool calls (#13023).
  if (Array.isArray(value.denied_actions) && value.denied_actions.length > 0) {
    return true
  }
  return readString(value.conversation_id) !== null
}

export function stdoutShowsModelTurn(stdout: string): boolean {
  return findInStdoutEnvelopes(stdout, (value) => (didRunModelTurn(value) ? true : null)) !== null
}
