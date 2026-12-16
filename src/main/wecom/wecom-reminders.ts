import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { WeComRoutedMessage } from './wecom-router'

const DAY = 86400000
export const WeComJobSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    externalId: z.string().min(1),
    sender: z.string().min(1),
    text: z.string().min(1),
    due: z.int().positive(),
    retryAfter: z.int().optional(),
    interval: z.int().min(60000).optional(),
    sessionId: z.string().optional(),
    acknowledged: z.int().nonnegative().default(0)
  })
)
export type WeComJob = z.infer<typeof WeComJobSchema>

export function jobId(externalId: string, message: string): string {
  return createHash('sha256')
    .update(JSON.stringify([externalId, message]))
    .digest('hex')
    .slice(0, 16)
}

export function advanceJob(job: WeComJob, now: number): WeComJob | null {
  if (!job.interval) {
    return null
  }
  const steps = Math.max(1, Math.floor((now - job.due) / job.interval) + 1)
  return { ...job, retryAfter: undefined, due: job.due + steps * job.interval, acknowledged: 0 }
}

export function expiredJob(job: WeComJob, now: number): boolean {
  return now - job.due > DAY
}

export function reminderCommand(
  message: Pick<WeComRoutedMessage, 'externalId' | 'senderUserId' | 'text' | 'msgid'>,
  now: number
) {
  const { text, externalId, senderUserId: sender, msgid } = message
  const list = /^\/reminders$/i.test(text)
  const cancel = /^\/cancel-reminder\s+([0-9a-f]{16})$/i.exec(text)
  const match = /^\/(remind|every)\s+(\d{1,6})(m|h|d)\s+(.+)$/is.exec(text)
  const chinese = /^(每隔)?(\d{1,6})(分钟|小时|天)(后)?提醒(?:我|大家)\s*(.+)$/s.exec(text)
  const cn = chinese && Boolean(chinese[1]) !== Boolean(chinese[4]) ? chinese : null
  if (!list && !cancel && !match && !cn && !/^\/(remind|every|cancel-reminder)\b/i.test(text)) {
    return null
  }
  return (jobs: WeComJob[]): string => {
    const mine = (j: WeComJob): boolean =>
      !j.sessionId && j.sender === sender && j.externalId === externalId
    if (list) {
      return (
        jobs
          .filter(mine)
          .map((j) => `${j.id} · ${new Date(j.due).toISOString()} · ${j.text.slice(0, 36)}`)
          .join('\n')
          .slice(0, 1200) || 'No reminders in this conversation.'
      )
    }
    if (cancel) {
      const i = jobs.findIndex((j) => mine(j) && j.id === cancel[1]?.toLowerCase())
      if (i === -1) {
        return 'Reminder not found.'
      }
      jobs.splice(i, 1)
      return 'Reminder cancelled.'
    }
    const unit = match?.[3]?.toLowerCase() ?? cn?.[3]
    const duration =
      Number(match?.[2] ?? cn?.[2]) *
      (unit === 'd' || unit === '天' ? DAY : unit === 'h' || unit === '小时' ? 3600000 : 60000)
    const body = (match?.[4] ?? cn?.[5])?.trim()
    if (!body || Buffer.byteLength(body) > 3000 || !(duration >= 60000 && duration <= 365 * DAY)) {
      return 'Use /remind 10m message or /every 1d message (1 minute to 365 days).'
    }
    const id = jobId(externalId, msgid)
    const repeat = match?.[1]?.toLowerCase() === 'every' || Boolean(cn?.[1])
    const existing = jobs.find((j) => j.id === id)
    if (!existing) {
      if (jobs.filter(mine).length >= 10 || jobs.length >= 100) {
        return 'Reminder limit reached.'
      }
      jobs.push({
        id,
        externalId,
        sender,
        text: body,
        due: now + duration,
        acknowledged: 0,
        ...(repeat ? { interval: duration } : {})
      })
    }
    return `${repeat ? 'Recurring reminder' : 'Reminder'} · ${new Date(existing?.due ?? now + duration).toISOString()} · ${id}`
  }
}
