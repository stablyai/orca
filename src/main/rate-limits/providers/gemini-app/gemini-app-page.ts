import type { GeminiAppUsage } from '../../../../shared/agent-usage/gemini-app-usage'

export type UsageCard = {
  language: string
  zone: string
  plans: string[]
  updates: string[]
  current: string[]
  weekly: string[]
}

function sourceTime(lines: string[], fetched: number): number | null {
  if (lines.length !== 1) {
    return null
  }
  if (/^Updated just now$/i.test(lines[0])) {
    return fetched
  }
  const match = /^Updated (\d{1,4}) (minute|hour)s? ago$/i.exec(lines[0])
  return match ? fetched - Number(match[1]) * (/hour/i.test(match[2]) ? 3600000 : 60000) : null
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

function localTime(day: Date, hour: number, minute: number): number | null {
  const value = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute)
  if (value.getHours() !== hour || value.getMinutes() !== minute) {
    return null
  }
  // The second occurrence of an ambiguous civil time is indistinguishable on the card.
  const later = new Date(value.getTime() + 3600000)
  return later.getHours() === hour && later.getMinutes() === minute ? null : value.getTime()
}

function resetTime(lines: string[], weekly: boolean, updated: number | null): number | null {
  const resets = lines.filter((line) => /^Resets\b/i.test(line))
  if (updated === null || resets.length !== 1) {
    return null
  }
  const match = /^Resets (?:(\w{3}) (\d{1,2}) )?at (0?[1-9]|1[0-2]):([0-5]\d) (AM|PM)$/i.exec(
    resets[0]
  )
  if (!match || Boolean(match[1]) !== weekly) {
    return null
  }
  const hour = (Number(match[3]) % 12) + (/pm/i.test(match[5]) ? 12 : 0)
  const minute = Number(match[4])
  const day = new Date(updated)
  if (weekly) {
    const month = MONTHS.indexOf(match[1])
    const date = Number(match[2])
    for (const offset of [0, 1, -1]) {
      const candidate = new Date(day.getFullYear() + offset, month, date, 12)
      if (candidate.getMonth() !== month || candidate.getDate() !== date) {
        continue
      }
      const time = localTime(candidate, hour, minute)
      if (time !== null && Math.abs(time - updated) <= 8 * 86400000) {
        return time
      }
    }
    return null
  }
  const time = localTime(day, hour, minute)
  if (time === null || time >= updated - 60000) {
    return time
  }
  day.setDate(day.getDate() + 1)
  return localTime(day, hour, minute)
}

function used(lines: string[]): number | null {
  const values = lines.filter((line) => line.includes('%'))
  const match = values.length === 1 && /^(\d{1,3}(?:\.\d+)?)%\s+used$/i.exec(values[0])
  return match && Number(match[1]) <= 100 ? Number(match[1]) : null
}

export function parseGeminiAppUsage(card: UsageCard, fetchedAt: number): GeminiAppUsage {
  const current = used(card.current)
  const weekly = used(card.weekly)
  if (
    !/^en(?:-|$)/i.test(card.language) ||
    card.zone !== Intl.DateTimeFormat().resolvedOptions().timeZone ||
    current === null ||
    weekly === null
  ) {
    return { status: 'unsupported' }
  }
  const updatedAt = sourceTime(card.updates, fetchedAt)
  const plan = card.plans.length === 1 ? card.plans[0].toUpperCase() : ''
  return {
    status: 'ok',
    plan: /^(ULTRA|PRO|PLUS)$/.test(plan) ? plan : null,
    current: { usedPercent: current, resetsAt: resetTime(card.current, false, updatedAt) },
    weekly: { usedPercent: weekly, resetsAt: resetTime(card.weekly, true, updatedAt) },
    updatedAt,
    fetchedAt
  }
}
