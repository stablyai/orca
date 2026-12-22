import * as z from 'zod'

export const botDeleteReply = z.looseObject({
  deleted: z.literal(true),
  googleSetupCleanupUnconfirmed: z.boolean().optional()
})

// Only the page or native shell that received this host's actual reply may show its warning.
const pending = new Map<string, string>()

export function rememberBotCleanupWarning(hostId: string, replyId: string): void {
  // A suspended session may return much later. Keep only the latest warning per host.
  pending.set(hostId, replyId)
}

export function takeBotCleanupWarning(hostId: string, replyId: string): boolean {
  return pending.get(hostId) === replyId && pending.delete(hostId)
}
