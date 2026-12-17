// Review entries for inbound Lark messages that failed to reach a chat or may have run.
import type { LarkPendingReview } from './lark-state-codec'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import type { LarkAppCredential } from './lark-credential-store'
import type { Bot } from '../../shared/bot-types'
import type { Delivery } from '../external-conversations/external-conversation-types'

type ReviewStore = Pick<LarkStateStore, 'upsertReview' | 'removeReview' | 'listReviews'>

function excerptOf(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= 120 ? line : `${line.slice(0, 119)}…`
}

export function recordLarkReview(
  store: ReviewStore,
  routed: LarkRoutedMessage,
  status: LarkPendingReview['status'],
  now: number
): void {
  const { app, bot, ...rest } = routed
  store.upsertReview({
    appId: app.appId,
    messageId: routed.event.messageId,
    botId: bot.id,
    payload: JSON.stringify(rest),
    excerpt: excerptOf(routed.text),
    status,
    createdAt: now
  })
}

export function recordLarkReviewIfAbsent(
  store: ReviewStore,
  routed: LarkRoutedMessage,
  status: LarkPendingReview['status'],
  now: number
): void {
  if (
    store.listReviews(routed.app.appId).some((entry) => entry.messageId === routed.event.messageId)
  ) {
    return
  }
  recordLarkReview(store, routed, status, now)
}

export function clearLarkReview(store: ReviewStore, routed: LarkRoutedMessage): void {
  store.removeReview(routed.app.appId, routed.event.messageId)
}

/** The routed message a stored entry describes, without its bot or app credentials. */
export function parseLarkReview(
  entry: LarkPendingReview
): Omit<LarkRoutedMessage, 'app' | 'bot'> | null {
  try {
    const parsed: unknown = JSON.parse(entry.payload)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('event' in parsed) ||
      !('text' in parsed) ||
      !('role' in parsed) ||
      !('isGroup' in parsed) ||
      !('teammateContext' in parsed)
    ) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the payload was written by recordLarkReview from a routed message
    return parsed as Omit<LarkRoutedMessage, 'app' | 'bot'>
  } catch {
    return null
  }
}

const retryClaims = new Map<string, { appId: string; dismissed: boolean }>()

export async function retryStoredLarkReviews(
  store: Pick<LarkStateStore, 'listReviews' | 'removeReview'>,
  app: LarkAppCredential,
  bots: readonly Bot[],
  dispatch: (routed: LarkRoutedMessage) => Promise<void>
): Promise<number> {
  let retried = 0
  for (const snapshot of store.listReviews(app.appId)) {
    if (snapshot.status !== 'retryable') {
      continue
    }
    const key = `${app.appId}\0${snapshot.messageId}`
    if (retryClaims.has(key)) {
      continue
    }
    const current = store
      .listReviews(app.appId)
      .find((entry) => entry.messageId === snapshot.messageId)
    if (
      !current ||
      current.status !== 'retryable' ||
      current.createdAt !== snapshot.createdAt ||
      current.payload !== snapshot.payload
    ) {
      continue
    }
    retryClaims.set(key, { appId: app.appId, dismissed: false })
    try {
      const routing = parseLarkReview(current)
      const bot = bots.find((candidate) => candidate.id === current.botId)
      if (!routing || !bot) {
        store.removeReview(app.appId, current.messageId)
        continue
      }
      try {
        await dispatch({ app, bot, ...routing })
      } catch {
        // The dispatch records its own review entry when it fails again.
      }
      if (retryClaims.get(key)?.dismissed) {
        store.removeReview(app.appId, snapshot.messageId)
        continue
      }
      const stillQueued = store
        .listReviews(app.appId)
        .some((entry) => entry.messageId === snapshot.messageId)
      if (!stillQueued) {
        retried += 1
      }
    } finally {
      retryClaims.delete(key)
    }
  }
  return retried
}

export function dismissStoredLarkReviews(
  store: Pick<LarkStateStore, 'listReviews' | 'removeReview'>,
  appId: string
): number {
  for (const claim of retryClaims.values()) {
    if (claim.appId === appId) {
      claim.dismissed = true
    }
  }
  const entries = store.listReviews(appId)
  for (const entry of entries) {
    store.removeReview(appId, entry.messageId)
  }
  return entries.length
}

export async function retryLarkReviewForHost(
  host: {
    stateStore: Pick<LarkStateStore, 'listReviews' | 'removeReview'>
    credentialStore: { getApp(appId: string): Promise<LarkAppCredential | null> }
    bridge: { dispatchInbound(routed: LarkRoutedMessage): Promise<void> }
    clients: ReadonlyMap<string, unknown>
    deps: { getBots: () => readonly Bot[] }
  },
  appId: string
): Promise<number> {
  if (!host.clients.has(appId)) {
    return 0
  }
  const app = await host.credentialStore.getApp(appId)
  if (!app) {
    return 0
  }
  return retryStoredLarkReviews(host.stateStore, app, host.deps.getBots(), (routed) =>
    host.bridge.dispatchInbound(routed)
  )
}

export function recordLarkDeliveryOutcome(
  store: ReviewStore,
  routed: LarkRoutedMessage,
  delivery: Delivery,
  now: number,
  changed?: () => void
): void {
  if (delivery.outcome === 'accepted') {
    if (
      store
        .listReviews(routed.app.appId)
        .some((entry) => entry.messageId === routed.event.messageId)
    ) {
      clearLarkReview(store, routed)
      changed?.()
    }
    return
  }
  recordLarkReview(store, routed, delivery.outcome === 'refused' ? 'retryable' : 'uncertain', now)
  changed?.()
}
