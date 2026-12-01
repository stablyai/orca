// Routes eligible bot item mail and item-origin worker reports into one fresh background session
// per item while open, publishes owed owner replies to Home as passive notes, persists active
// state across restarts, and releases idle item sessions once settled.
import type { Bot } from '../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { TurnEndedVerdict } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type {
  StructuredMailRouteDecision,
  StructuredMailTargetRouter
} from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { botItemMailImageBlocks } from '../runtime/orchestration/mailbox/structured-mail/bot-item-mail-images'
import { classifyItemTurnMail, mayRouteItemTurnMessage } from './bot-item-turn-eligibility'
import type { BotItemTurnRouterDeps } from './bot-item-turn-runtime'
import { settleItemTurnDeliveries, type ItemTurnSessionState } from './bot-item-turn-settlement'
import type { StoredItemTurnSession } from './bot-item-turn-store'

const ITEM_READ_DEADLINE_MS = 2_000
const SESSION_START_DEADLINE_MS = 5_000

export class BotItemTurnRouter<TBot extends Pick<Bot, 'id' | 'paused'> = Bot> {
  private readonly activeByItem = new Map<string, ItemTurnSessionState>()
  private readonly activeBySession = new Map<string, ItemTurnSessionState>()
  private readonly itemLocks = new Map<string, Promise<void>>()

  constructor(private readonly deps: BotItemTurnRouterDeps<TBot>) {}

  mayRoute(db: OrchestrationDb, message: MessageRow, targetSessionId?: string): boolean {
    if (
      targetSessionId &&
      (this.deps.isGroupMember(targetSessionId) || this.deps.isConnectorBound(targetSessionId))
    ) {
      return false
    }
    return mayRouteItemTurnMessage(db, message)
  }

  isItemTurnSession(sessionId: string): boolean {
    return this.ensureActiveBySession(sessionId) !== null
  }

  forgetSession(sessionId: string): void {
    const active = this.activeBySession.get(sessionId)
    if (active) {
      this.forgetActive(active)
    } else {
      this.deps.store?.delete(sessionId)
    }
  }

  async turnSnapshot(sessionId: string, botId: string): Promise<string | null> {
    const active = this.ensureActiveBySession(sessionId)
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
    if (
      !eligible ||
      this.deps.isGroupMember(defaultTarget.sessionId) ||
      this.deps.isConnectorBound(defaultTarget.sessionId)
    ) {
      return null
    }
    const existingActive = this.ensureActiveBySession(defaultTarget.sessionId)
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
      let active = this.ensureActiveByItem(home.bot.id, eligible.itemUid)
      let createdFresh = false
      if (active && !this.deps.isSessionAlive(active.sessionId)) {
        this.forgetActive(active)
        active = null
      }
      if (!active) {
        const startDeadline = this.deps.sessionStartDeadlineMs ?? SESSION_START_DEADLINE_MS
        let timedOut = false
        const startPromise = this.deps.startItemSession(home.bot, item).catch(() => null)
        void startPromise.then((lateId) => {
          if (timedOut && lateId) {
            void this.deps.closeUnusedSession(lateId).catch(() => undefined)
          }
        })
        const sessionId = await withTimeout(startPromise, startDeadline, null)
        if (!sessionId) {
          timedOut = true
          return null
        }
        if (!this.deps.isSessionAlive(sessionId)) {
          void this.deps.closeUnusedSession(sessionId).catch(() => undefined)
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
          pendingAdmissions: 0,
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
          if (createdFresh && active.inFlight.size === 0 && active.pendingAdmissions === 0) {
            this.forgetActive(active)
            void this.deps.closeUnusedSession(active.sessionId).catch(() => undefined)
          }
          return null
        }
      }
      const targetSession = active
      targetSession.pendingAdmissions += 1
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
            itemTitle: item.title,
            admittedAt: Date.now()
          })
          this.persistActive(targetSession)
        },
        onSettled: (admitted) => {
          targetSession.pendingAdmissions = Math.max(0, targetSession.pendingAdmissions - 1)
          if (
            !admitted &&
            createdFresh &&
            targetSession.inFlight.size === 0 &&
            targetSession.pendingAdmissions === 0
          ) {
            this.forgetActive(targetSession)
            void this.deps.closeUnusedSession(targetSession.sessionId).catch(() => undefined)
          }
        }
      }
    })
  }

  /** Publish owed Home reply as soon as the turn replies (before any child workers hold turnEnded). */
  async turnReplied(sessionId: string, turnId: string): Promise<void> {
    const active = this.ensureActiveBySession(sessionId)
    if (!active) {
      return
    }
    await settleItemTurnDeliveries(this.deps, active, turnId, 'finished', (s) =>
      this.persistActive(s)
    )
  }

  async turnEnded(sessionId: string, turnId: string, ended?: TurnEndedVerdict): Promise<void> {
    const active = this.ensureActiveBySession(sessionId)
    if (!active) {
      return
    }
    const outcome: 'finished' | 'failed' = ended?.outcome === 'failure' ? 'failed' : 'finished'
    await settleItemTurnDeliveries(this.deps, active, turnId, outcome, (s) => this.persistActive(s))
    await runKeyedSerializedOperation(this.itemLocks, active.itemKey, async () => {
      if (
        this.activeBySession.get(sessionId) !== active ||
        active.inFlight.size > 0 ||
        active.pendingAdmissions > 0
      ) {
        return
      }
      const pending = await this.deps.hasPendingWork(sessionId).catch(() => false)
      if (
        !pending &&
        this.activeBySession.get(sessionId) === active &&
        active.inFlight.size === 0 &&
        active.pendingAdmissions === 0
      ) {
        this.forgetActive(active)
        await this.deps.releaseSession(sessionId).catch(() => undefined)
      }
    })
  }

  private ensureActiveBySession(sessionId: string): ItemTurnSessionState | null {
    const existing = this.activeBySession.get(sessionId)
    if (existing) {
      return existing
    }
    const stored = this.deps.store?.getBySession(sessionId)
    return stored ? this.hydrate(stored) : null
  }

  private ensureActiveByItem(botId: string, itemUid: string): ItemTurnSessionState | null {
    const itemKey = `${botId}:${itemUid}`
    const existing = this.activeByItem.get(itemKey)
    if (existing) {
      return existing
    }
    const stored = this.deps.store?.getByItem(botId, itemUid)
    return stored ? this.hydrate(stored) : null
  }

  private hydrate(stored: StoredItemTurnSession): ItemTurnSessionState {
    const itemKey = `${stored.botId}:${stored.itemUid}`
    const active: ItemTurnSessionState = {
      itemKey,
      botId: stored.botId,
      itemUid: stored.itemUid,
      itemNumber: stored.itemNumber,
      itemTitle: stored.itemTitle,
      homeSessionId: stored.homeSessionId,
      sessionId: stored.sessionId,
      oweOwnerReply: stored.oweOwnerReply,
      pendingAdmissions: 0,
      inFlight: new Map(stored.deliveries.map((d) => [d.deliveryKey, d]))
    }
    this.activeByItem.set(itemKey, active)
    this.activeBySession.set(stored.sessionId, active)
    return active
  }

  private persistActive(active: ItemTurnSessionState): void {
    this.deps.store?.save({
      sessionId: active.sessionId,
      botId: active.botId,
      itemUid: active.itemUid,
      itemNumber: active.itemNumber,
      itemTitle: active.itemTitle,
      homeSessionId: active.homeSessionId,
      oweOwnerReply: active.oweOwnerReply,
      deliveries: [...active.inFlight.values()]
    })
  }

  private forgetActive(active: ItemTurnSessionState): void {
    if (this.activeByItem.get(active.itemKey) === active) {
      this.activeByItem.delete(active.itemKey)
    }
    if (this.activeBySession.get(active.sessionId) === active) {
      this.activeBySession.delete(active.sessionId)
    }
    this.deps.store?.delete(active.sessionId)
  }
}
