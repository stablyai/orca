import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { stripPoolDirectionSuffix } from '../../../../shared/agent-usage/display/grouped-usage-pool'
import { selectAntigravitySummaryBuckets } from '../../../../shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { deriveMostConstrainedWindow } from '../../rate-limit-bucket-summary'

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
  disabledBucketIds?: string[]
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
      ...(reading.disabledBucketIds
        ? { antigravityDisabledBucketIds: reading.disabledBucketIds }
        : {}),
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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

function parseBucket(
  raw: RawBucket,
  groupName: string,
  siblings: number
): AntigravityUsageBucket | null {
  const id = readString(raw.id)
  const fraction = raw.remaining_fraction
  if (!id || typeof fraction !== 'number' || !Number.isFinite(fraction)) {
    return null
  }
  const usedPercent = Math.min(100, Math.max(0, Math.round((1 - fraction) * 100)))
  const windowName = readString(raw.name)
  return {
    id,
    name: formatBucketName(groupName, windowName, siblings),
    // Structured fields let renderers label without parsing display names.
    group: groupName,
    ...(windowName ? { windowName } : {}),
    usedPercent,
    // Preserve unknown-window quota as a named bucket; RateLimitWindow requires numeric duration.
    windowMinutes: windowMinutesFor(readString(raw.window)) ?? 0,
    resetsAt: parseResetsAt(raw.reset_time),
    resetDescription: null
  }
}

function parseGroups(groups: unknown[]) {
  const disabledBucketIds: string[] = []
  const parsed: AntigravityUsageBucket[] = []
  for (const group of groups) {
    if (!isRecord(group)) {
      continue
    }
    const groupName = readString(group.name)
    const buckets = Array.isArray(group.buckets) ? group.buckets : []
    if (!groupName) {
      continue
    }
    const enabled: RawBucket[] = []
    for (const bucket of buckets) {
      if (!isRecord(bucket)) {
        continue
      }
      // Disabled is unmetered. Keep its identity without drawing an unused bucket (#22511).
      if (bucket.disabled === true) {
        const id = readString(bucket.id)
        if (id) {
          disabledBucketIds.push(id)
        }
      } else {
        enabled.push(bucket)
      }
    }
    for (const bucket of enabled) {
      const result = parseBucket(bucket, groupName, enabled.length)
      if (result) {
        parsed.push(result)
      }
    }
  }
  return { buckets: parsed, disabledBucketIds }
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
  const { buckets, disabledBucketIds } = parseGroups(data.groups)
  const emptyQuotaNote = buckets.length === 0 ? readEmptyGroupDescriptions(data.groups) : null
  if (data.groups.length > 0 && buckets.length === 0 && !emptyQuotaNote) {
    return null
  }
  const summaryBuckets = selectAntigravitySummaryBuckets(buckets)
  const windowsOf = (minutes: number): AntigravityUsageBucket[] =>
    summaryBuckets.filter((bucket) => bucket.windowMinutes === minutes)
  return {
    session: deriveMostConstrainedWindow(windowsOf(SESSION_WINDOW_MINUTES)),
    weekly: deriveMostConstrainedWindow(windowsOf(WEEKLY_WINDOW_MINUTES)),
    buckets,
    ...(disabledBucketIds.length ? { disabledBucketIds } : {}),
    emptyQuotaNote
  }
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
