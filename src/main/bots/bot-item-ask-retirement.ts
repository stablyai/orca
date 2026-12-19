// A bot's ask stays on the owner's phones until its item leaves Needs you (answered, cancelled, done),
// on this host or on the paired server this desktop relayed it from.
import { botItemUidOfPaneKey } from '../../shared/bots/bot-notification-pane-keys'

// First look soon after an ask; then less often while it waits, and not at all once none is live.
const FIRST_CHECK_MS = 30_000
const CHECK_CAP_MS = 10 * 60_000
const ASK_PREFIX = 'bot-item-ask:'

export type BotItemAskDelivery = {
  notificationId: string
  paneKey?: string
  executionHost?: string
}

export type BotItemAskRetirementDeps = {
  liveDeliveries: () => readonly BotItemAskDelivery[]
  dismiss: (notificationId: string) => void
  /** The item's status where it lives: null when it is gone, undefined when that host can't say now. */
  itemStatus: (
    itemUid: string,
    executionHost: string | undefined
  ) => Promise<string | null | undefined>
  /** Calls back with each notice this host sends, so a new ask is looked at again soon. */
  onDispatched: (listener: (notificationId: string | undefined) => void) => () => void
}

/** The producer id inside a relayed delivery id (`["runtime:…","bot-item-ask:…"]`), or the id itself. */
function producerIdOf(notificationId: string): string {
  if (!notificationId.startsWith('[')) {
    return notificationId
  }
  try {
    const parsed: unknown = JSON.parse(notificationId)
    return Array.isArray(parsed) && typeof parsed[1] === 'string' ? parsed[1] : notificationId
  } catch {
    return notificationId
  }
}

/** The item a live delivery asks about, or null for any other notice. */
export function askedItemUid(delivery: BotItemAskDelivery): string | null {
  if (!producerIdOf(delivery.notificationId).startsWith(ASK_PREFIX)) {
    return null
  }
  return botItemUidOfPaneKey(delivery.paneKey)
}

/** Retires answered asks; true while some ask is still waiting on its owner. */
export async function retireAnsweredBotItemAsks(deps: BotItemAskRetirementDeps): Promise<boolean> {
  let waiting = false
  for (const delivery of deps.liveDeliveries()) {
    const uid = askedItemUid(delivery)
    if (!uid) {
      continue
    }
    const status = await deps.itemStatus(uid, delivery.executionHost).catch(() => undefined)
    if (status !== undefined && status !== 'needs_you') {
      deps.dismiss(delivery.notificationId)
    } else {
      waiting = true
    }
  }
  return waiting
}

export function startBotItemAskRetirement(deps: BotItemAskRetirementDeps): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let rescanPending = false
  let delay = FIRST_CHECK_MS
  let stopped = false
  const schedule = (): void => {
    if (stopped || timer) {
      return
    }
    if (running) {
      rescanPending = true
      return
    }
    timer = setTimeout(() => {
      timer = null
      running = true
      rescanPending = false
      void retireAnsweredBotItemAsks(deps)
        .catch((error: unknown) => {
          console.warn('[bot-items] retiring answered asks failed', error)
          return true
        })
        .then((waiting) => {
          running = false
          const rescan = rescanPending
          rescanPending = false
          if (waiting || rescan) {
            delay = rescan ? FIRST_CHECK_MS : Math.min(delay * 2, CHECK_CAP_MS)
            schedule()
          }
        })
    }, delay)
    timer.unref?.()
  }
  const stopListening = deps.onDispatched((notificationId) => {
    if (notificationId && producerIdOf(notificationId).startsWith(ASK_PREFIX)) {
      delay = FIRST_CHECK_MS
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      schedule()
    }
  })
  // Asks still live from before a restart.
  schedule()
  return () => {
    stopped = true
    stopListening()
    if (timer) {
      clearTimeout(timer)
    }
  }
}
