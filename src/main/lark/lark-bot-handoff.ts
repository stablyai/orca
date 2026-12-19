// Bot-to-bot handoff admission helpers and per-thread consecutive bot-hop circuit breaker.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import { localSenderRole, type LocalConnectorAdmission } from '../local-connectors/admission'
import { listLarkMessageAttachments } from './lark-attachments'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkAuthorizedDispatch, LarkBufferedLine } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export const DEFAULT_MAX_CONSECUTIVE_BOT_HOPS = 3
const MAX_TRACKED_THREADS = 1_000

type HopState = { hops: number; pausedNotified: boolean }

export type BotHopDecision =
  | { allowed: true }
  | { allowed: false; shouldNotify: boolean; maxHops: number }

export const isLarkBotSender = (senderType: string): boolean =>
  senderType === 'bot' || senderType === 'app'

/** Peer bots may only act as explicitly invited `member`s for this app, never as `owner`. */
export function resolveLarkBotSenderRole(
  bot: Pick<Bot, 'members'>,
  appId: string,
  senderOpenId: string
): 'member' | null {
  return localSenderRole(bot, 'lark', appId, null, senderOpenId) === 'member' ? 'member' : null
}

/** Returns an invited member's configured display name for this app when available. */
export function resolveLarkMemberName(
  bot: Pick<Bot, 'members'>,
  appId: string,
  senderOpenId: string
): string | undefined {
  const member = bot.members.find(
    (m) => botMemberSource(m) === 'lark' && m.workspaceId === appId && m.id === senderOpenId
  )
  const name = member?.name.trim()
  return name && name !== senderOpenId ? name : undefined
}

/** Stable per-thread scope key shared across top-level starts, mid-thread handoffs, and human resets. */
export function larkBotHopScopeId(
  thread: { threadId: string; rootMessageId: string } | null | undefined,
  event: Pick<LarkInboundMessageEvent, 'rootId' | 'threadId' | 'messageId'>
): string {
  return (
    thread?.rootMessageId ?? event.rootId ?? thread?.threadId ?? event.threadId ?? event.messageId
  )
}

export function formatBotHandoffPausedNote(maxHops: number): string {
  return `Paused automatic bot-to-bot handoff after ${maxHops} consecutive bot turns in this thread. Send a message to continue.`
}

/** Caps consecutive bot-triggered turns per group thread until a human speaks in that thread. */
export class LarkBotHopTracker {
  private readonly maxHops: number
  private readonly threads = new Map<string, HopState>()

  constructor(maxHops: number = DEFAULT_MAX_CONSECUTIVE_BOT_HOPS) {
    this.maxHops = Math.max(1, maxHops)
  }

  resetThread(appId: string, scopeId: string): void {
    this.threads.delete(`${appId}:${scopeId}`)
  }

  recordBotHop(appId: string, scopeId: string): BotHopDecision {
    const key = `${appId}:${scopeId}`
    const current = this.threads.get(key) ?? { hops: 0, pausedNotified: false }
    if (current.hops >= this.maxHops) {
      return { allowed: false, shouldNotify: !current.pausedNotified, maxHops: this.maxHops }
    }
    this.setBounded(key, { hops: current.hops + 1, pausedNotified: false })
    return { allowed: true }
  }

  markPauseNotified(appId: string, scopeId: string): void {
    const key = `${appId}:${scopeId}`
    const current = this.threads.get(key)
    if (current && current.hops >= this.maxHops) {
      this.setBounded(key, { hops: current.hops, pausedNotified: true })
    }
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.threads.keys()) {
      if (key.startsWith(prefix)) {
        this.threads.delete(key)
      }
    }
  }

  private setBounded(key: string, value: HopState): void {
    if (!this.threads.has(key) && this.threads.size >= MAX_TRACKED_THREADS) {
      const oldest = this.threads.keys().next().value
      if (oldest !== undefined) {
        this.threads.delete(oldest)
      }
    }
    this.threads.set(key, value)
  }
}

export type GroupBotDecision =
  | { kind: 'ignore' }
  | { kind: 'buffer'; line: LarkBufferedLine }
  | { kind: 'pause_note'; text: string }
  | { kind: 'route'; role: 'member'; senderName?: string }

/** Evaluates a group message from another bot: allowlist, explicit @-mention, and hop-cap circuit breaker. */
export function evaluateLarkGroupBotMessage(params: {
  appId: string
  bot: Bot
  event: LarkInboundMessageEvent
  text: string | null
  mentionedBot: boolean
  hasThread: boolean
  hopScopeId: string
  botHops: LarkBotHopTracker
}): GroupBotDecision {
  const { appId, bot, event, text, mentionedBot, hasThread, hopScopeId, botHops } = params
  const role = resolveLarkBotSenderRole(bot, appId, event.senderOpenId)
  const senderName = resolveLarkMemberName(bot, appId, event.senderOpenId)
  if (!mentionedBot) {
    if (hasThread && role && !bot.paused && text) {
      return {
        kind: 'buffer',
        line: { userId: event.senderOpenId, ...(senderName ? { name: senderName } : {}), text }
      }
    }
    return { kind: 'ignore' }
  }
  // Never send turn-away notices to another bot (avoids bot-to-bot notice loops).
  if (!role || bot.paused) {
    return { kind: 'ignore' }
  }
  const hasDownloadable = listLarkMessageAttachments(event.msgType, event.content).some(
    (a) => a.kind !== 'unsupported'
  )
  if (text === null && !hasDownloadable) {
    return { kind: 'ignore' }
  }
  const hop = botHops.recordBotHop(appId, hopScopeId)
  if (!hop.allowed) {
    return hop.shouldNotify
      ? { kind: 'pause_note', text: formatBotHandoffPausedNote(hop.maxHops) }
      : { kind: 'ignore' }
  }
  return { kind: 'route', role, ...(senderName ? { senderName } : {}) }
}

export type LarkGroupBotDispatchContext = {
  stateStore: Pick<LarkStateStore, 'findThread' | 'recordSeenPerson'>
  admission: Pick<LocalConnectorAdmission, 'bufferTeammateLine' | 'takeTeammateContext'>
  botHops: LarkBotHopTracker
  now: () => number
  sendNote?: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string
  ) => Promise<boolean | void>
}

/** Runs group bot-sender evaluation and invokes the matching router callback. */
export async function dispatchLarkGroupBotMessage(
  ctx: LarkGroupBotDispatchContext,
  input: { app: LarkAppCredential; bot: Bot; event: LarkInboundMessageEvent; text: string | null },
  dispatch: (details: LarkAuthorizedDispatch) => Promise<void>
): Promise<void> {
  const { app, bot, event, text } = input
  const mentionedBot = Boolean(
    app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
  )
  const thread = ctx.stateStore.findThread(app.appId, {
    threadId: event.threadId,
    rootMessageId: event.rootId
  })
  const hopScopeId = larkBotHopScopeId(thread, event)
  if (mentionedBot) {
    ctx.stateStore.recordSeenPerson(app.appId, event.senderOpenId, '', ctx.now())
  }
  const decision = evaluateLarkGroupBotMessage({
    appId: app.appId,
    bot,
    event,
    text,
    mentionedBot,
    hasThread: Boolean(thread),
    hopScopeId,
    botHops: ctx.botHops
  })
  if (decision.kind === 'buffer' && thread) {
    ctx.admission.bufferTeammateLine(app.appId, thread.threadId, decision.line)
  } else if (decision.kind === 'pause_note') {
    if (ctx.sendNote && (await ctx.sendNote(app, event, decision.text)) !== false) {
      ctx.botHops.markPauseNotified(app.appId, hopScopeId)
    }
  } else if (decision.kind === 'route') {
    await dispatch({
      role: decision.role,
      isGroup: true,
      mentionedBot,
      thread,
      senderName: decision.senderName,
      ...ctx.admission.takeTeammateContext(app.appId, thread?.threadId)
    })
  }
}
