import type { LarkBridgeDeps } from './lark-bridge'
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkProgressRecovery } from './lark-progress-recovery'
import { randomUUID } from 'node:crypto'
import type { ConnectorTurnActivity } from '../../shared/connectors/connector-turn-activity-contract'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkCardActionEvent } from './lark-ws-events'
import type { LarkTurnSlot, LarkTurnUi } from './lark-status-cards'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { LARK_WORKING_STATUS_TEXT } from './lark-progress-cards'

type ProgressClient = Pick<
  LarkRestClient['nativeProgress'],
  'create' | 'append' | 'finish' | 'closed'
>
type Bubble = Awaited<ReturnType<ProgressClient['create']>>

/** One ordered writer per turn. A slow endpoint retains only the latest pending update. */
export class LarkNativeProgress {
  private bubble?: Bubble
  private readonly runId = randomUUID()
  private lastTimestamp = 0
  private count = 0
  private lastLine = ''
  private pending = ''
  private writing = false
  private ended = false
  private failed = false
  private stopping = false

  constructor(
    private readonly client: ProgressClient,
    readonly turnId: number,
    private readonly chatId: string,
    private readonly origin?: string
  ) {}

  update(line: string): void {
    if (!line || this.ended || this.failed || line === this.lastLine) {
      return
    }
    this.lastLine = line
    this.pending = line
    this.flush()
  }

  finish(success: boolean): void {
    if (this.ended) {
      return
    }
    this.ended = true
    if (!success) {
      this.failed = true
    }
    this.flush()
  }

  matches(event: LarkCardActionEvent): boolean {
    return (
      !this.ended &&
      !this.failed &&
      !this.stopping &&
      !!this.bubble &&
      this.chatId === event.openChatId &&
      this.bubble.messageId === event.openMessageId &&
      this.bubble.cotId === event.actionValue.cot_id &&
      (event.actionValue.message_id === undefined ||
        event.actionValue.message_id === this.bubble.messageId)
    )
  }

  async stop(cancel: () => Promise<boolean>): Promise<boolean> {
    this.stopping = true
    try {
      const accepted = await cancel()
      if (accepted) {
        this.finish(false)
      }
      return accepted
    } finally {
      this.stopping = false
    }
  }

  private event(event_type: string, payload: Record<string, string>) {
    this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1)
    return { event_type, content: JSON.stringify(payload), timestamp: this.lastTimestamp }
  }

  private flush(): void {
    if (this.writing) {
      return
    }
    this.writing = true
    void this.write()
      .catch(() => this.abort())
      .finally(() => {
        this.writing = false
        if ((!this.failed && this.pending) || (this.ended && this.bubble)) {
          this.flush()
        }
      })
  }

  private async abort(): Promise<void> {
    const reason = this.ended && !this.failed ? 'done' : 'error'
    this.failed = true
    const bubble = this.bubble
    this.bubble = undefined
    if (bubble) {
      await this.client.finish(bubble.cotId, bubble.messageId, reason)
    }
  }

  private async write(): Promise<void> {
    if (!this.bubble && !this.ended) {
      this.bubble = await this.client.create(this.chatId, this.origin)
    }
    if (!this.bubble) {
      return
    }
    if (this.failed) {
      return this.abort()
    }
    const { cotId, messageId } = this.bubble
    const run = { threadId: messageId, runId: this.runId }
    const events = this.count === 0 ? [this.event('RUN_STARTED', run)] : []
    if (this.pending) {
      // Public narration stays visible outside Feishu’s folded reasoning section.
      const id = { messageId: `${this.runId}-${++this.count}` }
      events.push(
        this.event('TEXT_MESSAGE_START', { ...id, role: 'assistant' }),
        this.event('TEXT_MESSAGE_CONTENT', { ...id, delta: this.pending }),
        this.event('TEXT_MESSAGE_END', id)
      )
      this.pending = ''
    }
    const closing = this.ended
    if (closing) {
      events.push(this.event('RUN_FINISHED', { ...run, status: 'done' }))
    }
    await this.client.append(cotId, messageId, events)
    if (closing) {
      this.client.closed(cotId)
      this.bubble = undefined
    }
  }
}

export function clear(ui: LarkTurnUi, appId?: string): void {
  for (const queue of ui.turns.values()) {
    for (const slot of queue) {
      if (!appId || slot.accountId === appId) {
        slot.meta.progress?.finish(false)
      }
    }
  }
  ui.clearAccount(appId)
}

export function handle(
  ui: LarkTurnUi,
  client: LarkRestClient | null,
  event: ConversationEvent,
  enabled?: (appId: string) => boolean
): void {
  const slots = ui.turns.get(event.conversation.externalId)
  if (!slots) {
    return
  }
  if (event.kind === 'turn-started') {
    const slot = slots.find((s) => s.turnId === event.at)
    if (slot) {
      slot.meta.nativeProgressEnabled = Boolean(enabled?.(slot.accountId))
    }
  }
  if (event.kind === 'unlinked') {
    slots.forEach((s) => s.meta.progress?.finish(false))
  } else if (event.kind === 'turn-ended') {
    // A queued follow-up may retain this slot after the original turn ends.
    slots
      .find((s) => s.meta.progress?.turnId === event.turnId)
      ?.meta.progress?.finish(event.stopReason === 'success')
  } else if (client && event.kind === 'turn-started' && !event.adopted) {
    updateNativeProgress(slots, client.nativeProgress, {
      kind: 'activity',
      turnId: event.at,
      text: LARK_WORKING_STATUS_TEXT
    })
  } else if (client && event.kind === 'activity') {
    updateNativeProgress(slots, client.nativeProgress, event)
  }
}

function updateNativeProgress(
  turns: LarkTurnSlot[],
  client: ProgressClient,
  event: ConnectorTurnActivity
): void {
  const slot = turns.find((s) => s.turnId === event.turnId)
  if (!slot?.active || !slot.meta.nativeProgressEnabled) {
    return
  }
  const { meta } = slot
  if (meta.isGroup && !meta.replyToMessageId) {
    return
  }
  // Only connector-safe, already redacted activity is eligible for the bubble.
  const line = [event.text, event.steps?.find((s) => s.status === 'in_progress')?.title]
    .filter(Boolean)
    .join('\n')
  if (!line) {
    return
  }
  if (meta.progress?.turnId !== event.turnId) {
    meta.progress?.finish(false)
    meta.progress = new LarkNativeProgress(client, event.turnId, meta.chatId, meta.replyToMessageId)
  }
  meta.progress.update(line)
}

export async function stop(
  ui: LarkTurnUi,
  event: LarkCardActionEvent,
  cancel: (appId: string, id: string, messageId: undefined, turnId: number) => Promise<boolean>
): Promise<boolean> {
  for (const slots of ui.turns.values()) {
    for (const slot of slots) {
      const progress = slot.meta.progress
      const { turnId } = slot
      if (
        slot.active &&
        slot.accountId === event.appId &&
        turnId !== undefined &&
        progress?.turnId === turnId &&
        progress.matches(event)
      ) {
        return progress.stop(() => cancel(slot.accountId, slot.externalId, undefined, turnId))
      }
    }
  }
  return false
}

export function consent(apps: ReadonlyMap<string, LarkAppCredential>, bots: () => readonly Bot[]) {
  return (appId: string): boolean => {
    const app = apps.get(appId)
    return Boolean(
      app?.region === 'feishu' &&
      bots()
        .find((bot) => bot.id === app.botId)
        ?.larkApps?.some(
          (link) => link.appId === appId && link.region === 'feishu' && link.nativeProgress
        )
    )
  }
}

export function registerClient(
  clients: Map<string, LarkRestClient>,
  client: LarkRestClient,
  recovery: LarkProgressRecovery
): void {
  clients.get(client.appId)?.nativeProgress.stop()
  client.nativeProgress.attach(recovery)
  clients.set(client.appId, client)
}

export function stopTurn(
  ui: LarkTurnUi,
  event: LarkCardActionEvent,
  deps: Pick<LarkBridgeDeps, 'seam' | 'host'>
) {
  return stop(ui, event, async (_app, externalId, _message, turnId) => {
    const result = await deps
      .seam()
      ?.cancel(
        deps.host(),
        { source: 'lark', externalId },
        `cot_stop_${randomUUID()}`,
        turnId,
        'current-turn'
      )
    return result?.outcome === 'accepted'
  })
}
