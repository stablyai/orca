import * as z from 'zod'

export const botDeleteReply = z.looseObject({
  deleted: z.literal(true),
  googleSetupCleanupUnconfirmed: z.boolean().optional()
})

// A deletion can outlive the session or WebView that sent it. Only an actual reply sets a warning.
const pending = new Set<string>()
const visible = new Map<string, () => void>()

export function rememberBotCleanupWarning(hostId: string): void {
  const show = visible.get(hostId)
  if (show) {
    show()
  } else {
    pending.add(hostId)
  }
}

export function watchBotCleanupWarnings(hostId: string, show: () => void): () => void {
  visible.set(hostId, show)
  if (pending.delete(hostId)) {
    show()
  }
  return () => {
    if (visible.get(hostId) === show) {
      visible.delete(hostId)
    }
  }
}
