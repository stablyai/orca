// Tracks out-of-record external-reach state across queued BotController operations so concurrent
// source additions never mask a private -> external transition while legacy bots stay untouched.
import type { Bot } from '#shared/bot-types'
import {
  applyExternalReachPolicy,
  evaluateExternalReachAutoDowngrade,
  type BotExternalReachContext,
  type BotExternalReachReason
} from '#shared/bots/permissions/bot-external-reach-policy'
import { botDeclaredPermissionModes } from '../bot-permission-mode'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { BotStore } from './bot-controller-store'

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

  /** Computes before/after out-of-record reach for a queued `syncExternalReach` step without
   *  advancing `lastSynced` until `commit()` runs after persistence succeeds. */
  prepareSync(
    botId: string,
    liveContext: BotExternalReachContext | undefined,
    change: { gained?: BotExternalReachReason; lost?: BotExternalReachReason }
  ): {
    previousContext: NormalizedExternalReach
    nextContext: NormalizedExternalReach
    commit: () => void
  } {
    const live = normalize(liveContext)
    if (change.lost === 'automation' || change.lost === 'connector') {
      const visible = this.withoutPending(botId, live)
      const previousContext = this.lastSynced.get(botId) ?? {
        ...visible,
        ...(change.lost === 'automation'
          ? { hasExternalAutomations: true }
          : { imessageConnected: true })
      }
      const nextContext: NormalizedExternalReach = {
        ...visible,
        ...(change.lost === 'automation'
          ? { hasExternalAutomations: false }
          : { imessageConnected: false })
      }
      return {
        previousContext,
        nextContext,
        commit: () => {
          this.lastSynced.set(botId, nextContext)
        }
      }
    }
    const previousContext = this.lastSynced.get(botId) ?? this.withoutPending(botId, live)
    const nextContext = this.withoutPending(botId, live, change.gained)
    return {
      previousContext,
      nextContext,
      commit: () => {
        if (change.gained) {
          this.setPending(botId, change.gained, false)
        }
        this.lastSynced.set(botId, nextContext)
      }
    }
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

  private withoutPending(
    botId: string,
    live: NormalizedExternalReach,
    resolvingGain?: BotExternalReachReason
  ): NormalizedExternalReach {
    const counts = this.pendingGains.get(botId)
    const unreconciled = this.unreconciledGains.get(botId)
    if (!counts && !unreconciled) {
      return live
    }
    const automationPending =
      (counts?.automation ?? 0) - (resolvingGain === 'automation' ? 1 : 0) > 0 ||
      (resolvingGain !== 'automation' && unreconciled?.has('automation') === true)
    const connectorPending =
      (counts?.connector ?? 0) - (resolvingGain === 'connector' ? 1 : 0) > 0 ||
      (resolvingGain !== 'connector' && unreconciled?.has('connector') === true)
    return {
      hasExternalAutomations: automationPending ? false : live.hasExternalAutomations,
      imessageConnected: connectorPending ? false : live.imessageConnected
    }
  }
}

/** Out-of-record external reach for host answers (never saved to disk). */
export function buildHostExternalReach(
  reach: BotExternalReachContext | undefined
): Bot['hostExternalReach'] {
  const externalAutomations = reach?.hasExternalAutomations === true
  const imessage = reach?.imessageConnected === true
  return externalAutomations || imessage
    ? {
        ...(externalAutomations ? { externalAutomations: true } : {}),
        ...(imessage ? { imessage: true } : {})
      }
    : undefined
}

/** Reconciles an out-of-record reach change against a stored bot inside `BotController`'s queue. */
export function reconcileStoredBotExternalReach(input: {
  tracker: BotExternalReachTracker
  store: BotStore & Partial<Pick<RuntimeStore, 'getSettings'>>
  botId: string
  change: {
    gained?: BotExternalReachReason
    lost?: BotExternalReachReason
    allowDeleting?: boolean
  }
  liveContext: BotExternalReachContext | undefined
  notifyBotsWritten: (catalogChanged: boolean) => void
  botPermissionChanged?: (bot: Bot) => void
}): Bot | null {
  const { tracker, store, botId, change, liveContext, notifyBotsWritten, botPermissionChanged } =
    input
  try {
    const stored = (change.allowDeleting ? store.getBotsIncludingPending() : store.getBots()).find(
      (entry) => entry.id === botId
    )
    if (!stored || (!change.allowDeleting && stored.deleting)) {
      return null
    }
    const { previousContext, nextContext, commit } = tracker.prepareSync(botId, liveContext, change)
    const settings = store.getSettings?.() ?? null
    const policy = evaluateExternalReachAutoDowngrade({
      previous: stored,
      next: stored,
      settings,
      declaredModes: botDeclaredPermissionModes(settings, stored.agent),
      previousContext,
      nextContext
    })
    const next = applyExternalReachPolicy(stored, policy)
    const changed =
      next.permissionMode !== stored.permissionMode ||
      next.allowExternalFullAccess !== stored.allowExternalFullAccess ||
      next.pendingAutoDowngradePermissionSync !== stored.pendingAutoDowngradePermissionSync ||
      JSON.stringify(next.externalReachAutoDowngradeNotice) !==
        JSON.stringify(stored.externalReachAutoDowngradeNotice)
    if (!changed) {
      commit()
      return stored
    }
    const saved: Bot = { ...next, updatedAt: Date.now() }
    store.saveBot(saved)
    commit()
    notifyBotsWritten(false)
    if (policy.downgraded) {
      botPermissionChanged?.(saved)
    }
    return saved
  } finally {
    tracker.consumeGain(botId, change.gained)
  }
}

/** Updates or clears the persisted `pendingAutoDowngradePermissionSync` flag on a stored bot. */
export function persistBotPendingAutoDowngradeSync(
  store: BotStore | null | undefined,
  botId: string,
  pending: boolean,
  notifyBotsWritten: (catalogChanged: boolean) => void
): void {
  const bot = store?.getBots().find((entry) => entry.id === botId)
  if (!store || !bot || (bot.pendingAutoDowngradePermissionSync === true) === pending) {
    return
  }
  const { pendingAutoDowngradePermissionSync: _prev, ...rest } = bot
  store.saveBot({
    ...rest,
    ...(pending ? { pendingAutoDowngradePermissionSync: true } : {}),
    updatedAt: Date.now()
  })
  notifyBotsWritten(false)
}
