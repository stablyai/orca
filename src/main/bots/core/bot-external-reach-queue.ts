// Tracks out-of-record external-reach state across queued BotController operations so concurrent
// source additions never mask a private -> external transition while legacy bots stay untouched.
import type {
  BotExternalReachContext,
  BotExternalReachReason
} from '#shared/bots/permissions/bot-external-reach-policy'

type NormalizedExternalReach = {
  hasExternalAutomations: boolean
  imessageConnected: boolean
}

type PendingGainCounts = {
  automation: number
  connector: number
}

function normalize(context?: BotExternalReachContext): NormalizedExternalReach {
  return {
    hasExternalAutomations: context?.hasExternalAutomations === true,
    imessageConnected: context?.imessageConnected === true
  }
}

export class BotExternalReachTracker {
  private readonly lastSynced = new Map<string, NormalizedExternalReach>()
  private readonly pendingGains = new Map<string, PendingGainCounts>()
  private readonly unreconciledGains = new Map<string, Set<BotExternalReachReason>>()

  /** Records a newly created bot's initial out-of-record reach state. */
  seed(botId: string, context?: BotExternalReachContext): void {
    this.lastSynced.set(botId, normalize(context))
  }

  /** Marks or clears an in-flight / unreconciled out-of-record reach gain before sync runs. */
  setPending(botId: string, source: BotExternalReachReason, pending: boolean): void {
    if (source !== 'automation' && source !== 'connector') {
      return
    }
    if (pending) {
      const set = this.unreconciledGains.get(botId) ?? new Set<BotExternalReachReason>()
      set.add(source)
      this.unreconciledGains.set(botId, set)
      return
    }
    const set = this.unreconciledGains.get(botId)
    if (!set) {
      return
    }
    set.delete(source)
    if (set.size === 0) {
      this.unreconciledGains.delete(botId)
    }
  }

  /** Marks an out-of-record reach gain at enqueue time before waiting on the controller queue. */
  enqueueGain(botId: string, gained?: BotExternalReachReason): void {
    if (gained !== 'automation' && gained !== 'connector') {
      return
    }
    const counts = this.pendingGains.get(botId) ?? { automation: 0, connector: 0 }
    counts[gained] += 1
    this.pendingGains.set(botId, counts)
  }

  /** Releases a previously enqueued gain when its queued step finishes or aborts early. */
  consumeGain(botId: string, gained?: BotExternalReachReason): void {
    if (gained !== 'automation' && gained !== 'connector') {
      return
    }
    const counts = this.pendingGains.get(botId)
    if (!counts) {
      return
    }
    counts[gained] = Math.max(0, counts[gained] - 1)
    if (counts.automation === 0 && counts.connector === 0) {
      this.pendingGains.delete(botId)
    }
  }

  /** Computes before/after out-of-record reach for a queued `syncExternalReach` step. */
  resolveSync(
    botId: string,
    liveContext: BotExternalReachContext | undefined,
    gained?: BotExternalReachReason
  ): { previousContext: NormalizedExternalReach; nextContext: NormalizedExternalReach } {
    const live = normalize(liveContext)
    const previousContext = this.lastSynced.get(botId) ?? this.withoutPending(botId, live)
    this.consumeGain(botId, gained)
    if (gained) {
      this.setPending(botId, gained, false)
    }
    const nextContext = this.withoutPending(botId, live)
    this.lastSynced.set(botId, nextContext)
    return { previousContext, nextContext }
  }

  /** Computes before/after out-of-record reach for an `update` step without consuming queued gains. */
  resolveUpdate(
    botId: string,
    liveContext: BotExternalReachContext | undefined
  ): { previousContext: NormalizedExternalReach; nextContext: NormalizedExternalReach } {
    const live = normalize(liveContext)
    const visible = this.withoutPending(botId, live)
    const previousContext = this.lastSynced.get(botId) ?? visible
    this.lastSynced.set(botId, visible)
    return { previousContext, nextContext: visible }
  }

  forget(botId: string): void {
    this.lastSynced.delete(botId)
    this.pendingGains.delete(botId)
    this.unreconciledGains.delete(botId)
  }

  private withoutPending(botId: string, live: NormalizedExternalReach): NormalizedExternalReach {
    const counts = this.pendingGains.get(botId)
    const unreconciled = this.unreconciledGains.get(botId)
    if (!counts && !unreconciled) {
      return live
    }
    const hideAutomation = (counts?.automation ?? 0) > 0 || unreconciled?.has('automation') === true
    const hideConnector = (counts?.connector ?? 0) > 0 || unreconciled?.has('connector') === true
    return {
      hasExternalAutomations: hideAutomation ? false : live.hasExternalAutomations,
      imessageConnected: hideConnector ? false : live.imessageConnected
    }
  }
}
