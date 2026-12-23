import { getIntlLocale } from '@/i18n/i18n'
import { z } from 'zod'
import type { Translate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { relativeAge } from './quibo-relative-age'
import type { QuiboClaudeLimits } from './quibo-shell-types'

// A host reads the limits every 15 minutes while someone looks at it, so an older one missed its turn.
const OLD_AFTER_MS = 30 * 60_000
const ASK_AGAIN_MS = 2 * 60_000
const READ = { timeoutMs: 12_000, background: true }

export const UNKNOWN_CLAUDE_LIMITS: QuiboClaudeLimits = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}

// Why `.catch(null)`: one unreadable part must not blank the limits that did arrive.
const WindowSchema = lazyZodSchema(() =>
  z
    .object({
      usedPercent: z.number().nullish().catch(null),
      resetsAt: z.number().nullish().catch(null)
    })
    .nullish()
    .catch(null)
)
const ReplySchema = lazyZodSchema(() =>
  z.object({
    rateLimits: z
      .object({
        claude: z
          .object({
            session: WindowSchema,
            weekly: WindowSchema,
            updatedAt: z.number().positive().nullish().catch(null)
          })
          .nullish()
      })
      .nullish()
  })
)

function formatReset(resetsAt: number | null | undefined, now: number): string | null {
  if (!resetsAt || resetsAt <= now) {
    return null
  }
  const mins = Math.round((resetsAt - now) / 60_000)
  if (mins < 60) {
    return `resets in ${mins}m`
  }
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) {
    return `resets in ${hrs}h ${mins % 60}m`
  }
  return `resets ${new Date(resetsAt).toLocaleDateString(getIntlLocale(), { weekday: 'short' })}`
}

/** A used percentage counts only until its window resets; after that the reading says nothing. */
export function parseClaudeLimits(reply: unknown, now = Date.now()): QuiboClaudeLimits {
  const claude = ReplySchema.parse(reply).rateLimits?.claude
  const read = (
    window: { usedPercent?: number | null; resetsAt?: number | null } | null | undefined
  ) => {
    const used = window?.usedPercent
    const passed = typeof used === 'number' && Boolean(window?.resetsAt && window.resetsAt <= now)
    return {
      percent: typeof used === 'number' && !passed ? Math.round(used) : null,
      reset: formatReset(window?.resetsAt, now),
      passed
    }
  }
  const session = read(claude?.session)
  const weekly = read(claude?.weekly)
  const readAt = claude?.updatedAt ?? null
  return {
    fiveHourPercent: session.percent,
    fiveHourReset: session.reset,
    fiveHourPassed: session.passed,
    weeklyPercent: weekly.percent,
    weeklyReset: weekly.reset,
    weeklyPassed: weekly.passed,
    readAt,
    old: readAt === null || now - readAt > OLD_AFTER_MS
  }
}

const hasReading = (limits: QuiboClaudeLimits): boolean =>
  limits.fiveHourPercent !== null ||
  limits.weeklyPercent !== null ||
  Boolean(limits.fiveHourPassed || limits.weeklyPassed)

const askedAt = new Map<string, number>()

/** The host's saved reading. An old one also makes the host read again, for the next poll. */
export async function getQuiboClaudeLimitsRpc(
  target: RuntimeClientTarget
): Promise<QuiboClaudeLimits> {
  const ask = (params: object): Promise<unknown> =>
    callRuntimeRpc<unknown>(target, 'accounts.list', { refreshUsage: false, ...params }, READ)
  const limits = parseClaudeLimits(await ask({}))
  const key = target.kind === 'environment' ? target.environmentId : 'local'
  const outdated = limits.old || limits.fiveHourPassed || limits.weeklyPassed
  // Why: this app reads its own account by itself, so without a reading there may be none to ask for.
  const worthAsking = target.kind === 'environment' || hasReading(limits)
  if (outdated && worthAsking && Date.now() - (askedAt.get(key) ?? 0) > ASK_AGAIN_MS) {
    askedAt.set(key, Date.now())
    // Only a watched host refreshes its limits; older ones ignore this and keep the old reading.
    void ask({ refreshStaleUsage: true }).catch(() => {})
  }
  return limits
}

export type ClaudeLimitWindow = {
  id: 'five-hour' | 'weekly'
  label: string
  percent: number | null
  reset: string | null
  passed: boolean
}

/** The windows with something to say: a percentage, or that it reset after the last reading. */
export function claudeLimitWindows(limits: QuiboClaudeLimits, t: Translate): ClaudeLimitWindow[] {
  const windows: ClaudeLimitWindow[] = [
    {
      id: 'five-hour',
      label: t('quibo.shell.health.claudeFiveHour', 'Claude 5h limit'),
      percent: limits.fiveHourPercent,
      reset: limits.fiveHourReset,
      passed: Boolean(limits.fiveHourPassed)
    },
    {
      id: 'weekly',
      label: t('quibo.shell.health.claudeWeekly', 'Claude weekly limit'),
      percent: limits.weeklyPercent,
      reset: limits.weeklyReset,
      passed: Boolean(limits.weeklyPassed)
    }
  ]
  return windows.filter(({ percent, passed }) => percent !== null || passed)
}

/** When the limits were read. */
export function claudeLimitsAge({ readAt }: QuiboClaudeLimits, t: Translate): string {
  return readAt
    ? t('quibo.shell.limits.read', 'read {{age}}', {
        age: relativeAge(t, new Date(readAt).toISOString())
      })
    : t('quibo.shell.limits.readUnknown', 'read at an unknown time')
}

/** One window in words; a reading that is not current says when it was made. */
export function claudeLimitText(
  { percent, reset, passed }: ClaudeLimitWindow,
  limits: QuiboClaudeLimits,
  t: Translate
): string {
  const age = claudeLimitsAge(limits, t)
  if (passed) {
    return t('quibo.shell.limits.passed', 'Unknown: it has reset, last {{read}}', { read: age })
  }
  return [`${percent}%`, reset, limits.old ? age : null].filter(Boolean).join(' · ')
}
