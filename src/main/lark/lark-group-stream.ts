// Answers in a normal group's message stream: quoted there, one chat per chain of quotes, as in a Telegram group.
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { isOwnLarkMessage } from './lark-action-context'
import table from './lark-card-word-table.json'
import type { LarkAppCredential } from './lark-credential-store'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

type PromptEvent = Extract<ConversationEvent, { kind: 'prompt' }>

/** How long a request in the stream has only its reaction: a quick answer leaves one message. */
export const LARK_QUIET_MS = 20_000
const QUOTE_READ_MS = 1_500

/** Asked in the stream, so answered there. A thread, a topic group and a direct chat keep their own way. */
export const isLarkStreamMessage = ({
  isGroup,
  event
}: Pick<LarkRoutedMessage, 'isGroup' | 'event'>): boolean => isGroup && !event.threadId

/** A chain of quotes is kept under its first request, as is a thread an automation answers in; others under Lark's `omt_` id. */
export function isLarkStreamConversation(
  stateStore: Pick<LarkStateStore, 'findThread'>,
  externalId: string
): boolean {
  const { appId = '', containerId } = parseLarkConversationExternalId(externalId) ?? {}
  const thread =
    containerId?.startsWith('om_') && stateStore.findThread(appId, { threadId: containerId })
  return Boolean(thread && !thread.openedByRun)
}

/** A turn that ended without an answer, `turnId` being the one last told to run. */
export const isSilentLarkTurn = (
  { fill }: Pick<JournalConnectorReplyRow, 'fill'>,
  turnId: number
): boolean => fill?.outcome === 'quiet' && fill.turnStartedAt === turnId

/** Whether a quote is of the assistant's own message, as a reply to a Telegram bot; undefined when it can't be read. */
export async function quotesLarkAssistant(
  client: Pick<LarkRestClient, 'getMessage'> | undefined,
  { appId, botOpenId }: Pick<LarkAppCredential, 'appId' | 'botOpenId'>,
  { parentId }: LarkInboundMessageEvent
): Promise<boolean | undefined> {
  const read = { maxRateLimitRetries: 0, timeoutMs: QUOTE_READ_MS }
  const [quoted] = (parentId && (await client?.getMessage(parentId, read).catch(() => []))) || []
  return quoted && isOwnLarkMessage(quoted, appId, botOpenId)
}

const STOP_WORDS = new Set(Object.values(table).map(({ stop }) => stop.toLowerCase()))

/** The Stop button's word in any language: there is no button before the card comes. */
export const isLarkStopWord = (text: string): boolean =>
  STOP_WORDS.has(
    text
      .trim()
      .replace(/[.!\u3002\uFF01]+$/, '')
      .toLowerCase()
  )

/** Requests in the stream whose card comes once they take long. */
export class LarkQuietRequests {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly asking = new Map<string, PromptEvent>()

  constructor(
    private readonly delayMs: number,
    private readonly inStream: (externalId: string) => boolean,
    private readonly due: (externalId: string, id: string) => void
  ) {}

  arm(externalId: string, ids: readonly string[]): void {
    for (const id of this.inStream(externalId) ? ids : []) {
      const key = `${externalId}\0${id}`
      if (!this.timers.has(key)) {
        const timer = setTimeout(() => {
          this.timers.delete(key)
          // An open question says enough; `answered` arms this again.
          void (this.asking.has(externalId) || this.due(externalId, id))
        }, this.delayMs)
        timer.unref?.()
        this.timers.set(key, timer)
      }
    }
  }

  /** Follows whether a question is open. */
  note(event: ConversationEvent): void {
    const { externalId } = event.conversation
    if (event.kind === 'prompt' && !event.answered && !event.closed) {
      this.asking.set(externalId, event)
    } else if (event.kind !== 'workers' && event.kind !== 'activity') {
      this.answered(externalId)
    }
  }

  /** The open question is gone; `promptId`: the one tapped here, which no event tells of. */
  answered(externalId: string, promptId?: string): void {
    const asked = this.asking.get(externalId)
    if (asked && (!promptId || asked.prompt.promptId === promptId)) {
      this.asking.delete(externalId)
      this.arm(externalId, asked.answers ?? [])
    }
  }

  clear(appId?: string): void {
    const gone = (key: string) => !appId || key.startsWith(`${appId}:`)
    for (const [key, timer] of this.timers) {
      if (gone(key)) {
        clearTimeout(timer)
        this.timers.delete(key)
      }
    }
    ;[...this.asking.keys()].filter(gone).forEach((id) => this.asking.delete(id))
  }
}

/** Work that goes on after a turn, and whether a word to the group came since the newest of it began. */
export class LarkBackgroundWork {
  private readonly counts = new Map<string, number>()
  private readonly untold = new Set<string>()

  note(event: Extract<ConversationEvent, { kind: 'workers' }>): void {
    const { externalId } = event.conversation
    const count = (event.tasks ?? 0) + (event.running ? (event.open ?? 1) : 0)
    void (count > (this.counts.get(externalId) ?? 0) && this.untold.add(externalId))
    void (count === 0 && this.untold.delete(externalId))
    this.counts.set(externalId, count)
  }

  readonly isUntold = (externalId: string): boolean => this.untold.has(externalId)
  readonly told = (externalId: string): boolean => this.untold.delete(externalId)

  clear(appId?: string): void {
    for (const known of [this.counts, this.untold]) {
      for (const externalId of known.keys()) {
        void ((!appId || externalId.startsWith(`${appId}:`)) && known.delete(externalId))
      }
    }
  }
}
