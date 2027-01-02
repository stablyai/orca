// Where an agent's mail meant for one of its chats lands: that chat while it takes mail, else the Home
// Chat of the person it was for, including the reports of workers a room member started once that
// member's chat closes.
import type { Bot } from '#shared/bot-types'
import type { BotGroupMember } from '#shared/bots/groups/bot-group'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  botChatMailReach,
  botChatTakingMail,
  botChatTakingMailNow
} from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { runtimeBotChats } from './bot-chat-session'
import { handOverBotChatToHome, isBotHandoverSuppressed } from '../runs/bot-side-chat-handover'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import { claimTakenOverItemUploads, openItemUploads } from '../items/bot-item-attachment-claims'
import type { BotItemRecord } from '../items/bot-items-schema'
import { botHome } from '#shared/bots/chats/bot-home-of'

/** The session mail for `chatId` reaches; its person's Home Chat once that chat takes none (a room
 *  deleted or left, a chat closed), so item changes and worker reports are never left without a reader. */
export async function botMailSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string
): Promise<string> {
  const original = await botChatTakingMail(runtime, bot, chatId)
  if (original) {
    return original.sessionId
  }
  return botHomeMailSession(runtime, bot, botHomeOfChat(runtime, bot, chatId))
}

/** The Home Chat session that takes the bot's mail now. */
export async function botHomeMailSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  homeOf: ReturnType<typeof botHomeOfChat> = 'owner'
): Promise<string> {
  const home = await runtimeBotChats(runtime).ensure(bot.id, homeOf)
  return botChatTakingMailNow(runtime, bot, home)?.sessionId ?? home
}

/** The Home Chat session that takes over the `openItems` items of a chat that ended, once it claims
 *  their files; null when Home could not open, and then the saved Home claims them. */
export async function botHomeTakingItems(
  runtime: OrcaRuntimeService,
  bot: Bot,
  homeOf: ReturnType<typeof botHomeOfChat>,
  chatId: string,
  /** Every session id `chatId`'s items may be under. */
  chatIds: readonly string[],
  openItems: number
): Promise<string | null> {
  const warn = (error: unknown) => {
    console.warn('[bots] could not claim handed-over item files', error)
    return null
  }
  const items = openItems > 0 ? await runtime.parts.bots.botItems.existingStore().catch(warn) : null
  const uploads = items ? ((await openItemUploads(items, bot.id, chatIds).catch(warn)) ?? []) : []
  for (let attempt = 0; ; attempt++) {
    const home = await botHomeMailSession(runtime, bot, homeOf).catch(() => null)
    const claimant = home ?? botHome(bot, homeOf)
    if (!claimant || uploads.length === 0) {
      return home
    }
    await claimTakenOverItemUploads(runtime.parts.bots.botItems, claimant, uploads, chatIds).catch(
      warn
    )
    if (attempt === 1 || botMailSessionStillCurrent(runtime, bot.id, chatId, claimant)) {
      return home
    }
  }
}

/** The destination still takes this mail after a claim; check and insert in the same turn. */
export function botMailSessionStillCurrent(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  sessionId: string
): boolean {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    return false
  }
  const home = botHome(bot, botHomeOfChat(runtime, bot, chatId))
  const recipient =
    botChatTakingMailNow(runtime, bot, chatId) ?? (home && botChatTakingMailNow(runtime, bot, home))
  // The saved Home id can still name a retired chat while a reset creates its successor.
  return !!recipient && recipient.sessionId === sessionId
}

/** The session an item's Chat link opens: the current Home Chat once the Home Chat it came from is
 *  confirmed closed, else the item's own chat. */
export async function botItemChatOpenTarget(
  runtime: Parameters<typeof botChatMailReach>[0],
  bot: Bot,
  { chatId, source }: Pick<BotItemRecord, 'chatId' | 'source'>
): Promise<string> {
  const home = botHome(bot, 'owner')
  if (source.kind !== 'home' || !home) {
    return chatId
  }
  const reach = await botChatMailReach(runtime, bot, chatId)
  return reach.kind === 'closed' ? home : chatId
}

export type CloseMemberChatOutcome = StructuredAgentSessionCloseOutcome & {
  handoverFailed?: boolean
}

/** Hands a closed room member chat's active Runs and automations back to its bot's Home Chat. */
export async function handOverMemberChat(
  runtime: OrcaRuntimeService,
  member: BotGroupMember,
  options?: { chatTitle?: string | null; strict?: boolean }
): Promise<void> {
  if (isBotHandoverSuppressed(member.botId)) {
    return
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === member.botId)
  if (!bot) {
    return
  }
  await handOverBotChatToHome(runtime, bot, {
    sessionIds: [member.sessionId],
    chatId: member.sessionId,
    chatTitle: options?.chatTitle ?? null,
    reason: 'closed',
    ...(options?.strict ? { strict: true } : {})
  })
}

/** Closes a room member's chat and returns its close outcome. When `awaitStartEndMs` is given,
 *  waits up to that budget for a cancelled start to prove exit before deciding `stopped`. */
export async function closeMemberChatWithOutcome(
  runtime: OrcaRuntimeService,
  member: BotGroupMember,
  options?: { awaitStartEndMs?: number; strictHandover?: boolean }
): Promise<CloseMemberChatOutcome> {
  // A closed host would skip the close, leaving the chat taking mail and its Runs where they are.
  await runtime.parts.chatHost?.ensureStructuredAgentSessionHost().catch(() => undefined)
  const suppressed = isBotHandoverSuppressed(member.botId)
  const chatTitle =
    readAgentSessionRecordStore()?.getRecord(member.sessionId)?.conversationName ?? null
  const closed = await closeStructuredAgentSessionChild(member.sessionId, {
    evictedBy: 'bot-group-member-close',
    runtime,
    skipBotHandover: true
  })
  const finish = async (strict = false): Promise<{ handoverFailed?: boolean; reason?: string }> => {
    if (suppressed || isBotHandoverSuppressed(member.botId)) {
      return {}
    }
    try {
      await handOverMemberChat(runtime, member, { chatTitle, strict })
      return {}
    } catch (error) {
      return { handoverFailed: true, reason: errorMessage(error) }
    }
  }
  if (closed.stopped) {
    const handed = await finish(options?.strictHandover)
    return handed.handoverFailed ? { ...closed, ...handed } : closed
  }
  if (closed.whenStartEnds) {
    if (options?.awaitStartEndMs !== undefined) {
      const settled = await withTimeout(closed.whenStartEnds, options.awaitStartEndMs, false)
      if (settled) {
        const handed = await finish(options?.strictHandover)
        return handed.handoverFailed
          ? { ...closed, stopped: true, ...handed }
          : { ...closed, stopped: true }
      }
    }
    void closed.whenStartEnds.then((settled) => (settled ? finish(false) : undefined))
  }
  return closed
}

/** Closes a room member's chat. The workers it started still report, so its Runs go to the chat
 *  that reads the bot's mail for it now (Home Chat), as its items' mail does. */
export async function closeMemberChat(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<void> {
  await closeMemberChatWithOutcome(runtime, member)
}
