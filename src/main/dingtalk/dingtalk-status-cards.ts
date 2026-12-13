// AI card lifecycle for a DingTalk turn: create + deliver, INPUTING, throttled progress, finalize, frame gaps.
import { isDingTalkTransientError } from './dingtalk-http'
import {
  createAndDeliverDingTalkCard,
  setDingTalkCardStatus,
  streamDingTalkCard
} from './dingtalk-card-api'
import type { DingTalkRestClient, DingTalkTarget } from './dingtalk-rest-client'
import type { DingTalkPendingCard, DingTalkStateStore } from './dingtalk-state-store'

// Back-to-back frames race the client's card pull and render "content load failed".
const FRAME_GAP_MS = 500
const STREAM_GAP_MS = 800
const CARD_UNAVAILABLE_MS = 10 * 60 * 1_000
export const DINGTALK_CARD_CONTENT_LIMIT = 18_000
export const DINGTALK_THINKING_TEXT = 'Thinking…'

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

export type DingTalkCardsDeps = {
  stateStore: DingTalkStateStore
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export class DingTalkCards {
  private readonly deps: DingTalkCardsDeps
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly chains = new Map<string, Promise<void>>()
  private readonly unavailableUntil = new Map<string, number>()

  constructor(deps: DingTalkCardsDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? defaultSleep
  }

  /** Posts a Thinking card; null when cards don't work for this robot, so the turn runs text-only. */
  async open(
    client: DingTalkRestClient,
    params: {
      externalId: string
      target: DingTalkTarget
      deliveryIds: readonly string[]
      templateId?: string
    }
  ): Promise<string | null> {
    const until = this.unavailableUntil.get(client.clientId)
    if (until !== undefined && this.now() < until) {
      return null
    }
    const outTrackId = `orca_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    try {
      await createAndDeliverDingTalkCard(client, {
        outTrackId,
        target: params.target,
        ...(params.templateId ? { templateId: params.templateId } : {})
      })
    } catch (error) {
      if (!isDingTalkTransientError(error)) {
        // No card permission or a template this app can't use: stop trying for a while.
        this.unavailableUntil.set(client.clientId, this.now() + CARD_UNAVAILABLE_MS)
      }
      return null
    }
    const now = this.now()
    this.deps.stateStore.upsertPendingCard({
      clientId: client.clientId,
      outTrackId,
      externalId: params.externalId,
      deliveryIds: [...params.deliveryIds],
      createdAt: now,
      deliveredAt: now
    })
    this.enqueue(outTrackId, async () => {
      const card = this.deps.stateStore.getPendingCard(client.clientId, outTrackId)
      if (card) {
        await this.ensureInputing(client, card).catch(() => undefined)
      }
    })
    return outTrackId
  }

  cardsAvailable(clientId: string): boolean {
    const until = this.unavailableUntil.get(clientId)
    return until === undefined || this.now() >= until
  }

  addDeliveries(clientId: string, outTrackId: string, deliveryIds: readonly string[]): void {
    const card = this.deps.stateStore.getPendingCard(clientId, outTrackId)
    if (card) {
      this.deps.stateStore.upsertPendingCard({
        ...card,
        deliveryIds: [...new Set([...card.deliveryIds, ...deliveryIds])]
      })
    }
  }

  /** A best-effort status line on the card; dropped when a newer one is already queued. */
  progress(client: DingTalkRestClient, outTrackId: string, text: string): void {
    this.enqueue(outTrackId, async () => {
      const card = this.deps.stateStore.getPendingCard(client.clientId, outTrackId)
      if (!card) {
        return
      }
      await this.ensureInputing(client, card)
      await this.gap(card, STREAM_GAP_MS)
      await streamDingTalkCard(client, outTrackId, text.replace(/\n+$/, ''), false)
      this.touch(client.clientId, outTrackId)
    })
  }

  /** Freezes the card on its final content; transient failures throw so the caller retries. */
  finalize(
    client: DingTalkRestClient,
    outTrackId: string,
    content: string,
    status: '3' | '5' = '3'
  ): Promise<void> {
    return this.enqueue(
      outTrackId,
      async () => {
        const card = this.deps.stateStore.getPendingCard(client.clientId, outTrackId)
        if (!card) {
          return
        }
        await this.ensureInputing(client, card)
        await this.gap(card, FRAME_GAP_MS)
        await streamDingTalkCard(client, outTrackId, content, true)
        this.touch(client.clientId, outTrackId)
        await this.gap(
          this.deps.stateStore.getPendingCard(client.clientId, outTrackId) ?? card,
          FRAME_GAP_MS
        )
        await setDingTalkCardStatus(client, outTrackId, status, content)
      },
      true
    )
  }

  private async ensureInputing(
    client: DingTalkRestClient,
    card: DingTalkPendingCard
  ): Promise<void> {
    if (card.inputingAt !== undefined) {
      return
    }
    await this.gap(card, FRAME_GAP_MS)
    await setDingTalkCardStatus(client, card.outTrackId, '2', DINGTALK_THINKING_TEXT)
    const now = this.now()
    const latest = this.deps.stateStore.getPendingCard(client.clientId, card.outTrackId)
    if (latest) {
      this.deps.stateStore.upsertPendingCard({ ...latest, inputingAt: now, lastFrameAt: now })
    }
    card.inputingAt = now
    card.lastFrameAt = now
  }

  private async gap(card: DingTalkPendingCard, ms: number): Promise<void> {
    const last = card.lastFrameAt ?? card.deliveredAt
    const wait = last + ms - this.now()
    if (wait > 0) {
      await this.sleep(wait)
    }
  }

  private touch(clientId: string, outTrackId: string): void {
    const card = this.deps.stateStore.getPendingCard(clientId, outTrackId)
    if (card) {
      this.deps.stateStore.upsertPendingCard({ ...card, lastFrameAt: this.now() })
    }
  }

  private enqueue(outTrackId: string, run: () => Promise<void>, rethrow = false): Promise<void> {
    const prev = this.chains.get(outTrackId) ?? Promise.resolve()
    const next = prev.then(run)
    const settled = next.catch(() => undefined)
    this.chains.set(outTrackId, settled)
    void settled.then(() => {
      if (this.chains.get(outTrackId) === settled) {
        this.chains.delete(outTrackId)
      }
    })
    return rethrow ? next : settled
  }
}
