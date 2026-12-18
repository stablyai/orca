// A linked chat's streamed replies. While its turn runs, each delivery's reply card is edited in
// place from the journal's view of the turn (thinking, tool steps, answer so far), at most once per
// gap; the reply outbox writes the final answer into the same card.
import {
  watchImDeliveryTurns,
  type ImDeliveryTurn,
  type ImStreamJournal
} from '../im-stream/im-stream-delivery-turn'
import { ImLiveStream } from '../im-stream/im-stream-live'
import { larkReplyAccount } from './lark-message-text'
import { replyLarkText } from './lark-bridge-delivery'
import { LarkApiError } from './lark-http-transport'
import { isLarkSendPermissionError } from './lark-send-permission'
import type { ConnectorLarkStreamingState } from '../../shared/connector-bot-lark-contract'
import type { LarkCard2 } from './lark-cards'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { buildLarkLiveCard } from './lark-stream-cards'

// Feishu edits a message for 14 days.
const EDITABLE_MS = 13 * 24 * 60 * 60_000

export type LarkStreamDeps = {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  getBotNameForApp: (appId: string) => string
  journal?: () => ImStreamJournal | undefined
  now?: () => number
  onStreamingChanged?: (appId: string, state: ConnectorLarkStreamingState | null) => void
}

const CARD_REFUSED_CODES = new Set([230001, 230025, 230031, 230099])

function missingScopesOf(message: string): string[] {
  const scopes = new Set<string>()
  for (const match of message.matchAll(/\[([^\]]+)\]/g)) {
    for (const token of (match[1] ?? '').split(/[\s,]+/)) {
      if (/^[a-z][a-z0-9_.:-]+$/i.test(token)) {
        scopes.add(token)
      }
    }
  }
  return [...scopes]
}

function classifyCardError(
  error: unknown
): { reason: 'permission' | 'card-refused'; missing?: string[] } | null {
  if (!(error instanceof LarkApiError)) {
    return null
  }
  if (
    isLarkSendPermissionError(error) ||
    error.code === 99991672 ||
    error.code === 99991679 ||
    error.code === 230027
  ) {
    const missing = missingScopesOf(error.apiMessage)
    return { reason: 'permission', ...(missing.length > 0 ? { missing } : {}) }
  }
  if (error.code !== null && CARD_REFUSED_CODES.has(error.code)) {
    return { reason: 'card-refused' }
  }
  return null
}

const cardKey = (appId: string, messageId: string): string => `${appId}\0${messageId}`
const watchKey = (appId: string, sessionId: string): string => `${appId}\0${sessionId}`

export class LarkStream {
  private readonly lives = new Map<string, { appId: string; live: ImLiveStream; token: object }>()
  private readonly watched = new Map<string, { appId: string; release: () => void }>()
  private readonly closing = new Set<string>()
  private readonly appStates = new Map<string, ConnectorLarkStreamingState>()
  private readonly missingScopes = new Map<string, string[]>()
  private readonly now: () => number

  constructor(private readonly deps: LarkStreamDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Follows the chat a Lark conversation is linked to; a delivery may move it to a new one. */
  watch(sessionId: string, appId: string): void {
    const key = watchKey(appId, sessionId)
    if (this.watched.has(key)) {
      return
    }
    const journal = this.deps.journal?.()
    if (!journal) {
      return
    }
    const release = watchImDeliveryTurns(journal, sessionId, larkReplyAccount(appId), (turn) => {
      void this.show(appId, turn).catch(() => {})
    })
    this.watched.set(key, { appId, release })
  }

  isStreaming(appId: string, messageId: string): boolean {
    return this.lives.has(cardKey(appId, messageId))
  }

  private setAppStreaming(appId: string, state: ConnectorLarkStreamingState | null): void {
    const current = this.appStates.get(appId) ?? null
    if (JSON.stringify(current) === JSON.stringify(state)) {
      return
    }
    if (state) {
      this.appStates.set(appId, state)
    } else {
      this.appStates.delete(appId)
    }
    this.deps.onStreamingChanged?.(appId, state)
  }

  /** Stops live edits for these deliveries and waits out the one in flight, so the final write is last. */
  async finish(appId: string, deliveryIds: readonly string[]): Promise<void> {
    if (deliveryIds.length === 0) {
      return
    }
    const cards = this.deps.stateStore
      .listPendingStatusCards(appId)
      .filter((card) => card.deliveryIds.some((id) => deliveryIds.includes(id)))
    await Promise.all(cards.map((card) => this.closeCard(cardKey(appId, card.messageId), true)))
  }

  stop(): void {
    for (const entry of this.watched.values()) {
      entry.release()
    }
    this.watched.clear()
    for (const appId of this.appStates.keys()) {
      this.setAppStreaming(appId, null)
    }
    void Promise.all([...this.lives.keys()].map((key) => this.closeCard(key)))
  }

  clearApp(appId: string): void {
    this.setAppStreaming(appId, null)
    this.missingScopes.delete(appId)
    for (const [key, entry] of this.watched) {
      if (entry.appId === appId) {
        entry.release()
        this.watched.delete(key)
      }
    }
    for (const [key, entry] of this.lives) {
      if (entry.appId === appId) {
        void this.closeCard(key)
      }
    }
  }

  private async closeCard(key: string, permanent = false): Promise<void> {
    if (permanent) {
      this.closing.add(key)
    }
    const entry = this.lives.get(key)
    this.lives.delete(key)
    await entry?.live.close()
  }

  private async show(appId: string, turn: ImDeliveryTurn): Promise<void> {
    const client = this.deps.getClient(appId)
    if (!client) {
      return
    }
    const card = this.deps.stateStore
      .listPendingStatusCards(appId)
      .findLast((each) => each.deliveryIds.some((id) => turn.deliveries.includes(id)))
    if (!card || card.patchedAnswerDeliveryId) {
      return
    }
    const key = cardKey(appId, card.messageId)
    if (turn.view.phase !== 'running') {
      await this.closeCard(key)
      return
    }
    if (this.closing.has(key)) {
      return
    }
    let entry = this.lives.get(key)
    if (!entry) {
      const cardId = card.messageId
      const externalId = card.externalId
      const deliveryId = card.deliveryIds[0]
      const token = {}
      const owns = () => this.lives.get(key)?.token === token
      const live = new ImLiveStream({
        write: async (text) => {
          if (!owns()) {
            return
          }
          // The card was replaced or claimed while this frame was waiting.
          if (!this.deps.stateStore.hasPendingStatusCard(appId, cardId)) {
            return
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: render only returns JSON.stringify of a LarkCard2 built here
          const content = JSON.parse(text) as LarkCard2
          await patchLiveStatusCard(client, this.deps.stateStore, appId, cardId, content, {
            throwOnError: true
          })
          if (owns()) {
            this.setAppStreaming(appId, { mode: 'cards' })
          }
        },
        classify: (error) => {
          const verdict = classifyCardError(error)
          if (!verdict) {
            return null
          }
          if (verdict.reason === 'permission') {
            if (verdict.missing?.length) {
              this.missingScopes.set(appId, verdict.missing)
            }
            return 'permission'
          }
          return 'card_refused'
        },
        render: (view) =>
          JSON.stringify(
            buildLarkLiveCard({
              view,
              botName: this.deps.getBotNameForApp(appId),
              canStop: true,
              stopValue: { action: 'stop', externalId }
            })
          ),
        deadline: this.now() + EDITABLE_MS,
        onDegraded: (reason) => {
          if (!owns()) {
            return
          }
          if (reason === 'permission' || reason === 'card_refused') {
            const missing = this.missingScopes.get(appId)
            this.setAppStreaming(appId, {
              mode: 'fallback',
              reason: reason === 'permission' ? 'permission' : 'card-refused',
              ...(missing && missing.length > 0 ? { missing } : {})
            })
            if (reason === 'permission' && deliveryId) {
              void replyLarkText(
                client,
                deliveryId,
                'Received in Orca. I’m working on this.'
              ).catch(() => undefined)
            }
          }
        },
        now: this.now
      })
      entry = { appId, live, token }
      this.lives.set(key, entry)
    }
    entry.live.update(turn.view)
  }
}
