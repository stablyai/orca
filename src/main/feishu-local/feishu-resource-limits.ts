export const FEISHU_MAX_PENDING_MESSAGES = 100
export const FEISHU_MAX_SENDER_MESSAGES_PER_MINUTE = 10
export const FEISHU_MAX_GROUP_SESSIONS_PER_BOT = 20
export const FEISHU_MAX_REFUSALS_PER_ACCOUNT = 200
export const FEISHU_SENDER_WINDOW_MS = 60_000
export const FEISHU_BUSY_NOTICE_INTERVAL_MS = 60_000
export const FEISHU_SETTLED_RETENTION_MS = 24 * 60 * 60_000
export const FEISHU_REVIEW_RETENTION_MS = 30 * 24 * 60 * 60_000
export const FEISHU_RECORD_MAX_AGE_MS = 7 * 24 * 60 * 60_000
export const FEISHU_REACTION_CLEANUP_MAX_AGE_MS = FEISHU_RECORD_MAX_AGE_MS

export type FeishuSenderRate = {
  windowStart: number
  count: number
}

export function feishuSenderRate(
  previous: FeishuSenderRate | undefined,
  now: number
): { allowed: boolean; rate: FeishuSenderRate } {
  const active =
    previous !== undefined &&
    now >= previous.windowStart &&
    now - previous.windowStart < FEISHU_SENDER_WINDOW_MS
  const windowStart = active ? previous.windowStart : now
  const count = active ? previous.count : 0
  return count >= FEISHU_MAX_SENDER_MESSAGES_PER_MINUTE
    ? { allowed: false, rate: { windowStart, count } }
    : { allowed: true, rate: { windowStart, count: count + 1 } }
}

export function feishuBusyNoticeDue(lastAt: number | undefined, now: number): boolean {
  return lastAt === undefined || now - lastAt >= FEISHU_BUSY_NOTICE_INTERVAL_MS
}

export function feishuPendingLimitReached(pending: number): boolean {
  return pending >= FEISHU_MAX_PENDING_MESSAGES
}
