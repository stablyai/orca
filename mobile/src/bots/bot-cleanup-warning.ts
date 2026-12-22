import * as z from 'zod'

export const botDeleteReply = z.looseObject({
  deleted: z.literal(true),
  googleSetupCleanupUnconfirmed: z.boolean().optional()
})

// Only the page or native shell that received this host's actual reply may show its warning.
const pending = new Set<string>()

export function rememberBotCleanupWarning(hostId: string, replyId: string): void {
  const key = JSON.stringify([hostId, replyId])
  pending.add(key)
  // Navigation can be cancelled before the host list consumes the warning.
  setTimeout(() => pending.delete(key), 30_000)
}

export function takeBotCleanupWarning(hostId: string, replyId: string): boolean {
  return pending.delete(JSON.stringify([hostId, replyId]))
}
