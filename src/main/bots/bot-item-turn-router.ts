// Routes eligible bot item mail and item-origin worker reports into one fresh background session
// per item while open, publishes owed owner replies to Home as passive notes, and releases idle
// item sessions once settled. Any deadline miss, error, or refusal falls back to the original route.
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import type { Bot } from '../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
import { structuredAgentSessionTurnAssistantMessage } from '../../shared/agent-session/requests/structured-agent-session-latest-request'
import { structuredAgentSessionTurnFailureLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import {
  itemTurnHomeNoteBody,
  itemTurnHomeNoteClientMessageId,
  makeItemTurnReplyNote,
  type BotItemTurnReplyNote
} from '../../shared/bots/bot-item-turn-note'
import type { TurnEndedVerdict } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type {
  StructuredMailRouteDecision,
  StructuredMailTargetRouter
} from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { botItemMailImageBlocks } from '../runtime/orchestration/mailbox/structured-mail/bot-item-mail-images'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { closeBotSession, requireStructuredHost, runtimeBotChats, startBotSession } from './bot-chat-session'
import {
  classifyItemTurnMail,
  mayRouteItemTurnMessage,
  type ItemTurnMailReason
} from './bot-item-turn-eligibility'
import { readBotItemTurnSnapshot } from './bot-item-turn-snapshot'
import type { BotItemRecord } from './bot-items-schema'

const ITEM_READ_DEADLINE_MS = 2_000
const SESSION_START_DEADLINE_MS = 5_000
const NOTE_RETRY_DELAYS_MS = [1_500, 5_000, 15_000] as const

type TrackedDelivery = {
  deliveryKey: string
  operationId: string
  messageIds: string[]
  reason: ItemTurnMailReason
  itemUid: string
  itemNumber: number
  itemTitle: string
}

type ActiveItemSession = {
  itemKey: string
  botId: string
  itemUid: string
  itemNumber: number
  itemTitle: string
  homeSessionId: string
  sessionId: string
  oweOwnerReply: boolean
  inFlight: Map<string, TrackedDelivery>
}

export type ItemTurnReadResult = {
  reply: string
  error?: string
  messageIds: string[]
}

export type BotItemTurnRouterDeps = {
  /** Resolves the owning bot when `sessionId` is its Home Chat (or an active item session); null otherwise. */
  resolveHomeBot: (sessionId: string) => { bot: Bot; homeSessionId: string } | null
  isGroupMember: (sessionId: string) => boolean
  isConnectorBound: (sessionId: string) => boolean
  readItem: (itemUid: string) => Promise<Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'number' | 'title'> | null>
  readSnapshot: (itemUid: string, oweOwnerReply: boolean) => Promise<string | null>
  startItemSession: (
    bot: Bot,
    item: Pick<BotItemRecord, 'uid' | 'number' | 'title'>
  ) => Promise<string>
  isSessionAlive: (sessionId: string) => boolean
  claimAttachments?: (sessionId: string, message: MessageRow) => Promise<boolean>
  closeUnusedSession: (sessionId: string) => Promise<void>
  releaseSession: (sessionId: string) => Promise<void>
  hasPendingWork: (sessionId: string) => Promise<boolean>
  readTurn: (sessionId: string, turnId: string) => Promise<ItemTurnReadResult | null>
  publishHomeNote: (botId: string, homeSessionId: string, note: BotItemTurnReplyNote) => Promise<void>
  itemReadDeadlineMs?: number
  sessionStartDeadlineMs?: number
  noteRetryDelaysMs?: readonly number[]
}

export class BotItemTurnRouter {
  private readonly activeByItem = new Map<string, ActiveItemSession>()
  private readonly activeBySession = new Map<string, ActiveItemSession>()
  private readonly itemLocks = new Map<string, Promise<void>>()

  constructor(private readonly deps: BotItemTurnRouterDeps) {}

  /** Synchronous pre-check so routable messages are never folded into a Home card. */
  mayRoute(db: OrchestrationDb, message: MessageRow): boolean {
    return mayRouteItemTurnMessage(db, message)
  }

  isItemTurnSession(sessionId: string): boolean {
    return this.activeBySession.has(sessionId)
  }

  async turnSnapshot(sessionId: string, botId: string): Promise<string | null> {
    const active = this.activeBySession.get(sessionId)
    if (!active || active.botId !== botId) {
      return null
    }
    return this.deps.readSnapshot(active.itemUid, active.oweOwnerReply).catch(() => null)
  }

  routeTarget: StructuredMailTargetRouter = async ({
    db,
    defaultTarget,
    message
  }): Promise<StructuredMailRouteDecision | null> => {
    const eligible = classifyItemTurnMail(db, message)
    if (!eligible) {
      return null
    }
    if (
      this.deps.isGroupMember(defaultTarget.sessionId) ||
      this.deps.isConnectorBound(defaultTarget.sessionId)
    ) {
      return null
    }
    const existingActive = this.activeBySession.get(defaultTarget.sessionId)
    const home = existingActive
      ? this.deps.resolveHomeBot(existingActive.homeSessionId)
      : this.deps.resolveHomeBot(defaultTarget.sessionId)
    if (!home || home.bot.paused) {
      return null
    }
    if (eligible.ownerBotId && eligible.ownerBotId !== home.bot.id) {
      return null
    }
    const itemKey = `${home.bot.id}:${eligible.itemUid}`
    return runKeyedSerializedOperation(this.itemLocks, itemKey, async () => {
      const readDeadline = this.deps.itemReadDeadlineMs ?? ITEM_READ_DEADLINE_MS
      const item = await withTimeout(
        this.deps.readItem(eligible.itemUid).catch(() => null),
        readDeadline,
        null
      )
      if (!item || item.ownerBotId !== home.bot.id) {
        return null
      }
      let active = this.activeByItem.get(itemKey)
      let createdFresh = false
      if (active && !this.deps.isSessionAlive(active.sessionId)) {
        this.forgetActive(active)
        active = undefined
      }
      if (!active) {
        const startDeadline = this.deps.sessionStartDeadlineMs ?? SESSION_START_DEADLINE_MS
        const sessionId = await withTimeout(
          this.deps.startItemSession(home.bot, item).catch(() => null),
          startDeadline,
          null
        )
        if (!sessionId || !this.deps.isSessionAlive(sessionId)) {
          if (sessionId) {
            void this.deps.closeUnusedSession(sessionId).catch(() => undefined)
          }
          return null
        }
        createdFresh = true
        active = {
          itemKey,
          botId: home.bot.id,
          itemUid: item.uid,
          itemNumber: item.number,
          itemTitle: item.title,
          homeSessionId: home.homeSessionId,
          sessionId,
          oweOwnerReply: eligible.reason === 'item-comment',
          inFlight: new Map()
        }
        this.activeByItem.set(itemKey, active)
        this.activeBySession.set(sessionId, active)
      } else {
        active.itemNumber = item.number
        active.itemTitle = item.title
        if (eligible.reason === 'item-comment') {
          active.oweOwnerReply = true
        }
      }
      if (this.deps.claimAttachments && botItemMailImageBlocks(message).length > 0) {
        const claimed = await withTimeout(
          this.deps.claimAttachments(active.sessionId, message).catch(() => false),
          readDeadline,
          false
        )
        if (!claimed) {
          if (createdFresh && active.inFlight.size === 0) {
            this.forgetActive(active)
            void this.deps.closeUnusedSession(active.sessionId).catch(() => undefined)
          }
          return null
        }
      }
      const targetSession = active
      return {
        target: { sessionId: targetSession.sessionId, dispatchId: defaultTarget.dispatchId },
        routed: true,
        onAdmitted: (operationId, members) => {
          const deliveryKey = members[0]?.id ?? operationId
          targetSession.inFlight.set(deliveryKey, {
            deliveryKey,
            operationId,
            messageIds: members.map((member) => member.id),
            reason: eligible.reason,
            itemUid: item.uid,
            itemNumber: item.number,
            itemTitle: item.title
          })
        },
        onFailed: () => {
          if (createdFresh && targetSession.inFlight.size === 0) {
            this.forgetActive(targetSession)
            void this.deps.closeUnusedSession(targetSession.sessionId).catch(() => undefined)
          }
        }
      }
    })
  }

  async turnEnded(sessionId: string, turnId: string, ended?: TurnEndedVerdict): Promise<void> {
    const active = this.activeBySession.get(sessionId)
    if (!active) {
      return
    }
    const turn = await this.deps.readTurn(sessionId, turnId).catch(() => null)
    const outcome: 'finished' | 'failed' = ended?.outcome === 'failure' ? 'failed' : 'finished'
    const matched = this.takeMatchedDeliveries(active, turn?.messageIds ?? [])
    active.oweOwnerReply = [...active.inFlight.values()].some(
      (delivery) => delivery.reason === 'item-comment'
    )
    const replyText =
      outcome === 'failed'
        ? (turn?.error?.trim() || turn?.reply.trim() || 'Item work turn could not finish.')
        : (turn?.reply.trim() ?? '')
    for (const delivery of matched) {
      const owesNote =
        (delivery.reason === 'item-comment' && (replyText.length > 0 || outcome === 'failed')) ||
        outcome === 'failed'
      if (!owesNote) {
        continue
      }
      const note = makeItemTurnReplyNote({
        deliveryKey: delivery.deliveryKey,
        itemUid: delivery.itemUid,
        itemNumber: delivery.itemNumber,
        itemTitle: delivery.itemTitle,
        sessionId,
        outcome,
        reply: replyText,
        at: Date.now()
      })
      void this.publishNoteWithRetry(active.botId, active.homeSessionId, note)
    }
    if (active.inFlight.size === 0) {
      const pending = await this.deps.hasPendingWork(sessionId).catch(() => false)
      if (!pending && this.activeBySession.get(sessionId) === active && active.inFlight.size === 0) {
        this.forgetActive(active)
        await this.deps.releaseSession(sessionId).catch(() => undefined)
      }
    }
  }

  private takeMatchedDeliveries(
    active: ActiveItemSession,
    messageIds: readonly string[]
  ): TrackedDelivery[] {
    if (messageIds.length > 0) {
      const idSet = new Set(messageIds)
      const matched: TrackedDelivery[] = []
      for (const [key, delivery] of active.inFlight) {
        if (delivery.messageIds.some((id) => idSet.has(id))) {
          matched.push(delivery)
          active.inFlight.delete(key)
        }
      }
      if (matched.length > 0) {
        return matched
      }
    }
    const first = active.inFlight.entries().next()
    if (!first.done) {
      active.inFlight.delete(first.value[0])
      return [first.value[1]]
    }
    return []
  }

  private async publishNoteWithRetry(
    botId: string,
    homeSessionId: string,
    note: BotItemTurnReplyNote
  ): Promise<void> {
    const delays = this.deps.noteRetryDelaysMs ?? NOTE_RETRY_DELAYS_MS
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        await this.deps.publishHomeNote(botId, homeSessionId, note)
        return
      } catch (error) {
        if (attempt === delays.length) {
          console.warn('[bots] could not publish item turn reply note to Home', error)
          return
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delays[attempt])
          timer.unref?.()
        })
      }
    }
  }

  private forgetActive(active: ActiveItemSession): void {
    if (this.activeByItem.get(active.itemKey) === active) {
      this.activeByItem.delete(active.itemKey)
    }
    if (this.activeBySession.get(active.sessionId) === active) {
      this.activeBySession.delete(active.sessionId)
    }
  }
}

export function runtimeBotItemTurnRouter(runtime: OrcaRuntimeService): BotItemTurnRouter {
  const chats = runtimeBotChats(runtime)
  return new BotItemTurnRouter({
    resolveHomeBot: (sessionId) => {
      const root = runtime.botItems.chatRootOf(sessionId)
      const bot = runtime.bots
        .list()
        .find((entry) => entry.chatSessionId && runtime.botItems.chatRootOf(entry.chatSessionId) === root)
      return bot && bot.chatSessionId ? { bot, homeSessionId: bot.chatSessionId } : null
    },
    isGroupMember: (sessionId) => isBotGroupMemberSession(sessionId),
    isConnectorBound: (sessionId) => {
      const links = runtime.store?.getExternalConversationLinks?.() ?? []
      return links.some((link) => link.orcaSessionId === sessionId)
    },
    readItem: (itemUid) => runtime.botItems.store().get(itemUid),
    readSnapshot: (itemUid, oweOwnerReply) =>
      readBotItemTurnSnapshot(runtime.botItems, itemUid, oweOwnerReply),
    startItemSession: async (bot, item) => {
      const sessionId = await startBotSession(runtime, bot, {
        background: true,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] },
        refuseDuringShutdown: true
      })
      void getStructuredAgentSessionHost()
        ?.setUserConversationName(sessionId, `Item #${item.number}: ${item.title}`, 'rename')
        .catch(() => undefined)
      return sessionId
    },
    isSessionAlive: (sessionId) => {
      const host = getStructuredAgentSessionHost()
      return host?.deps.store.getConversation(sessionId) != null
    },
    claimAttachments: async (sessionId, message) => {
      const store = getAgentSessionAttachmentStore()
      const claim = getAgentSessionAttachmentClaimer()
      if (!store || !claim) {
        return false
      }
      const images = botItemMailImageBlocks(message)
      if (images.length === 0) {
        return true
      }
      await claim(sessionId, { kind: 'message', role: 'user', blocks: images })
      return true
    },
    closeUnusedSession: async (sessionId) => {
      await closeBotSession(runtime, sessionId)
    },
    releaseSession: async (sessionId) => {
      await getStructuredAgentSessionHost()?.releaseIdleSession(sessionId)
    },
    hasPendingWork: async (sessionId) => {
      const db = runtime.getExistingOrchestrationDb?.()
      if (db && db.getStructuredMailSendMailboxesForSession(sessionId).length > 0) {
        return true
      }
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return false
      }
      const history = await host.history({ sessionId, direction: 'tail' })
      return (
        history.ok &&
        history.page.queuedMessages?.some((card) => card.state === 'waiting') === true
      )
    },
    readTurn: async (sessionId, turnId) => {
      const host = await requireStructuredHost(runtime)
      const { items } = (await host.journalReads(sessionId)).snapshot({ withoutToolOutput: true })
      const reply = structuredAgentSessionTurnAssistantMessage(items, turnId)
      const error = structuredAgentSessionTurnFailureLine(items, turnId)
      const messageIds: string[] = []
      for (const item of items) {
        if (
          item.turnScope?.kind === 'turn' &&
          item.turnScope.turnItemId === turnId &&
          item.body.kind === 'message' &&
          item.body.role === 'user' &&
          item.body.from
        ) {
          const notice = orchestrationMailNotice(item.body.from)
          if (notice) {
            messageIds.push(...notice.messages.map((m) => m.messageId))
          }
        }
      }
      return { reply, ...(error ? { error } : {}), messageIds }
    },
    publishHomeNote: async (botId, _homeSessionId, note) => {
      const host = await requireStructuredHost(runtime)
      const targetHome = await chats.ensure(botId)
      await writeStructuredAgentSessionOrcaNote(
        host,
        targetHome,
        itemTurnHomeNoteClientMessageId(note.deliveryKey),
        itemTurnHomeNoteBody(note)
      )
    }
  })
}
