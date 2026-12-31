// Whom a bot conversation acts for, as every check reads it: Orca's record, less the unknown causer an
// event run recorded before runs acted for their creator alone, when its automation proves that safe.
import { actsForOwner, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { Bot } from '#shared/bot-types'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import {
  automationHomeOf,
  botHomeOpenable,
  botHomePlaceholderAccount,
  type BotHomeOf
} from '#shared/bots/chats/bot-home-of'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatWorkPerson } from '../team-share/chat-work-person'
import type { RuntimeAutomationCommands } from '../../runtime/integrations/automations/runtime-automation-commands'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

export type BotConversationActsForSources = {
  parts: {
    /** Readers use the existing one: no database yet reads as one with no records, and never creates one. */
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDb' | 'getExistingOrchestrationDb'
    >
    /** `show` throws when the automation is gone. */
    commands: { automations: Pick<RuntimeAutomationCommands, 'listRuns' | 'show'> }
  }
}

const isUnknown = (asker: BotRequestAsker) => asker.kind === 'unknown'

/** `root` is the conversation's /clear root, which its record is keyed by. */
export function readBotConversationActsFor(
  sources: BotConversationActsForSources,
  root: string,
  db = sources.parts.orchestration.getExistingOrchestrationDb()
): BotConversationActsFor | undefined {
  return readBotConversationActsForMany(sources, [root], db).get(root)
}

/** Work-person reads omit owner-only records. All other reads keep the full stamp. */
export function readBotConversationActsForMany(
  sources: BotConversationActsForSources,
  roots: readonly string[],
  db = sources.parts.orchestration.getExistingOrchestrationDb(),
  purpose?: 'work-person'
): Map<string, BotConversationActsFor> {
  const recorded =
    db?.botConversationActsFor.listBotConversationActsFor(roots, purpose) ??
    new Map<string, BotConversationActsFor>()
  for (const [root, record] of recorded) {
    recorded.set(root, withoutLegacyRunUnknown(sources, root, record))
  }
  return recorded
}

function withoutLegacyRunUnknown(
  sources: BotConversationActsForSources,
  root: string,
  recorded: BotConversationActsFor
): BotConversationActsFor {
  // An old event run's row: its triggered_by names no event kind, and it holds the causer beside its creator.
  const legacyEventRun =
    recorded.triggeredBy !== undefined &&
    !recorded.triggeredBy.event &&
    recorded.actsFor.some(isUnknown) &&
    !recorded.actsFor.every(isUnknown)
  if (!legacyEventRun) {
    return recorded
  }
  // The unknown goes while the run's automation still exists: it acts for the owner.
  return legacyRunAutomationExists(sources, root)
    ? { ...recorded, actsFor: recorded.actsFor.filter((asker) => !isUnknown(asker)) }
    : recorded
}

function legacyRunAutomationExists(sources: BotConversationActsForSources, root: string): boolean {
  try {
    const { automations } = sources.parts.commands
    const run = automations
      .listRuns()
      .find((entry) => !entry.endedWait && entry.chatSessionId === root)
    return run !== undefined && automations.show(run.automationId) !== undefined
  } catch {
    return false
  }
}

/** Whose Home a chat's mail falls back to: the teammate whose chat it is (`chatWorkPerson`) while
 *  their share is usable, else the owner. Takes any session of the chat; the record is keyed by its
 *  /clear root. */
export function botHomeOfChat(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'>,
  sessionId: string
): BotHomeOf {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  return botHomesOfChats(sources, bot, [root]).get(root) ?? 'owner'
}

/** Whose Home each chat (by /clear root) falls under, in one database read: a teammate's Home row not
 *  made yet is theirs while they may have one; any other chat is the teammate whose chat it is
 *  (`chatWorkPerson`) while they may have a Home, else the owner's. */
export function botHomesOfChats(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'>,
  roots: readonly string[]
): Map<string, BotHomeOf> {
  const recorded = readBotConversationActsForMany(sources, roots)
  return new Map(
    roots.map((root): [string, BotHomeOf] => {
      const placeholder = botHomePlaceholderAccount(root)
      const person =
        placeholder !== null ? { accountId: placeholder } : chatWorkPerson(recorded.get(root))
      return [root, botHomeOpenable(bot, person) ? person : 'owner']
    })
  )
}

/** Whose Home an automation's "chat" runs and results use. */
export function automationHome(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'>,
  target: Pick<AutomationBotTarget, 'home' | 'chat'> | undefined
): BotHomeOf {
  return target
    ? automationHomeOf(target, (sessionId) => botHomeOfChat(sources, bot, sessionId))
    : 'owner'
}

/** `automationHome` for acting as that person: null when its chat's record does not prove who that
 *  is, where a run's message still goes to the owner's Home. */
export function recordedAutomationHome(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'>,
  target: Pick<AutomationBotTarget, 'home' | 'chat'>
): BotHomeOf | null {
  if (!target.home && target.chat) {
    const root = createChatOrcaSessionIdResolver()(target.chat.sessionId)
    const recorded = readBotConversationActsFor(sources, root)
    const person = chatWorkPerson(recorded)
    const proven =
      person === 'owner' ? actsForOwner(recorded?.actsFor ?? []) : botHomeOpenable(bot, person)
    if (!proven) {
      return null
    }
  }
  return automationHome(sources, bot, target)
}
