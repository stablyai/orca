// Orca's Tools and Rules a running bot chat should have, with the bot's name, against what its
// provider context holds. The block is the host's own: a newer build's reaches a chat on its first
// turn under that build, and a rename on the next turn of each chat. When this host kept the text the
// chat's provider conversation was opened with, only the lines that differ from it go: that text sits
// in the conversation's prompt, which compaction keeps, so each update stands on its own.

import type { BotAgent } from '../../../shared/bot-types'
import {
  BOT_RULES_IN_OPENING,
  formatBotRulesText,
  formatBotRulesUpdate
} from '../../../shared/bots/turns/bot-rules-update-text'
import {
  botConnectedChatApps,
  type ChatAppSource
} from '../../../shared/connectors/chat-app-registry'
import type { StructuredAgentInstructionsReplacedAfterOpen } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { StructuredAgentSessionTurnContextPlan } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { botTurnFingerprint as fingerprint } from '../soul-memory/bot-turn-memory-update'
import { botRulesBlock, type BotRulesOwner } from './bot-preamble'
import { type BotRulesCopies, NO_BOT_RULES_COPIES } from './bot-rules-copies'
import { rulesChange } from './bot-rules-change'

// Bumped when stored keys stop vouching for contexts; v2: resumed Claude kept its first prompt.
const KEY_VERSION = 'v2'

const textKey = (text: string): string => fingerprint(`${KEY_VERSION}\n${text}`)

/** The key a session's receipt stores for what an update sends. */
export const botRulesKey = (rules: { block: string; name: string }): string =>
  textKey(formatBotRulesText(rules))

const CHANGE_COPY =
  '[Orca rules update: only the lines of your name and Tools and Rules that differ from the copy at the start of your instructions follow, under the heading they sit beneath. Make each change to that copy; every line not shown stays as it is there, whatever an earlier update said. Nothing else changes.]'

// The chat may hold a later update (a rename back, a build rolled back): the opening applies again.
const OPENING_COPY =
  '[Orca rules update: your name and Tools and Rules are again exactly the copy at the start of your instructions; any earlier update no longer applies. Nothing else changes.]'

/** Saves what a chat is given, so a later update can send only what changed since. */
function keepBotRulesCopy(
  copies: BotRulesCopies,
  rules: { block: string; name: string }
): Promise<void> {
  return copies.keep(botRulesKey(rules), formatBotRulesText(rules)).catch(() => {})
}

/** The text the session's provider conversation was opened with, when this host kept it whole and
 *  it still vouches for a diff to `nowKey`. After a divergent resume on an agent that can replace
 *  its prompt on resume or compaction, the provider holds either `opened` or `resumed`: only a diff
 *  targeting `resumed` produces the exact rules from either base, while any other target (including
 *  back to `opened`) falls back to the whole text. */
async function openedText(
  copies: BotRulesCopies,
  sessionId: string,
  nowKey: string
): Promise<{ text: string; exact: boolean } | null> {
  const opening = await copies.opening(sessionId).catch(() => null)
  if (!opening || (opening.resumed !== null && nowKey !== opening.resumed)) {
    return null
  }
  const text = await copies.read(opening.opened).catch(() => null)
  return text !== null && textKey(text) === opening.opened
    ? { text, exact: opening.resumed === null }
    : null
}

/** What an update sends: the lines that differ from the text the conversation was opened with, when
 *  this host kept it and they are much shorter, else the whole text; when they are the same and the
 *  provider is certain to still hold that opening, that. */
async function rulesUpdateText(
  rules: BotTurnRules,
  copies: BotRulesCopies,
  sessionId: string
): Promise<string> {
  const now = formatBotRulesText(rules)
  const nowKey = textKey(now)
  const [, opened] = await Promise.all([
    keepBotRulesCopy(copies, rules),
    rules.replacedAfterOpen === 'shared'
      ? Promise.resolve(null)
      : openedText(copies, sessionId, nowKey)
  ])
  if (opened?.exact && opened.text === now) {
    return OPENING_COPY
  }
  const change = opened === null ? null : rulesChange(opened.text, now)
  return change ? `${CHANGE_COPY}\n\n${change}` : formatBotRulesUpdate(rules)
}

/** What a launch knows of the block. */
export type BotLaunchedRules = {
  /** The Tools and Rules this host renders for the session's agent. */
  block: string
  /** Session provider so dynamic host-setting and per-bot chat app rules refresh on later turns. */
  agent?: BotAgent
  /** The bot's name the launch prompt states. */
  name: string
  /** The session's resolved Orca CLI command, kept across rules updates. */
  cliCommand?: string
  /** Whether the launch gave the agent `block` (a fresh context, or one that rebuilds its prompt). */
  delivered: boolean
  /** The session's receipt: the key its context was confirmed to hold; null: unknown. */
  recorded: string | null
  /** Whether the agent rebuilds its prompt on every start, resumed or not. */
  rebuilt: boolean
  /** See `StructuredAgentDefinition.instructionsReplacedAfterOpen`. */
  replacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
}

export type BotTurnRules = {
  block: string
  agent?: BotAgent
  /** The bot's name as of the latest turn, or the launch's. */
  name: string
  cliCommand?: string
  /** The key the agent holds, as far as Orca knows; null: unknown, so the next turn sends it. */
  held: string | null
  /** The session's receipt as this host last knew it. */
  recorded: string | null
  rebuilt: boolean
  replacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
}

export function botLaunchedTurnRules(launch: BotLaunchedRules): BotTurnRules {
  const { block, agent, name, cliCommand, delivered, recorded, rebuilt, replacedAfterOpen } = launch
  return {
    block,
    ...(agent ? { agent } : {}),
    name,
    ...(cliCommand ? { cliCommand } : {}),
    held: delivered ? botRulesKey(launch) : recorded,
    recorded,
    rebuilt,
    ...(replacedAfterOpen ? { replacedAfterOpen } : {})
  }
}

/** What a confirmed open records: the key, and whether any context it opens was given it. Its text
 *  is kept, and a conversation opened with it (a new one, or one whose prompt is rebuilt) remembers
 *  it, so a later update sends only what differs from it. A resumed open on an agent that can
 *  replace its prompt narrows or clears that remembered opening; a shared-folder agent clears it. */
export function botLaunchedInstructions(
  rules: BotTurnRules,
  copies: BotRulesCopies = NO_BOT_RULES_COPIES,
  opened?: { sessionId: string; created: boolean }
): { key: string; rebuilt: boolean } {
  const key = botRulesKey(rules)
  void keepBotRulesCopy(copies, rules)
  if (opened) {
    const { sessionId, created } = opened
    if (rules.replacedAfterOpen === 'shared') {
      void copies.forget(sessionId).catch(() => {})
    } else if (rules.rebuilt || created) {
      void copies.opened(sessionId, key).catch(() => {})
    } else if (rules.replacedAfterOpen === 'resume') {
      void copies.resumed(sessionId, key).catch(() => {})
    }
  }
  return { key, rebuilt: rules.rebuilt }
}

/** Refreshes a running chat's rules block and name from live bot and chat-app state. */
export function resolvedBotTurnRules(
  orcaRules: BotTurnRules,
  botId: string,
  bot: BotRulesOwner | null,
  currentBotChatApps?: (botId: string, agent: BotAgent) => readonly ChatAppSource[] | null
): BotTurnRules {
  const { agent, block, name, cliCommand } = orcaRules
  const nextChatApps = currentBotChatApps && agent ? currentBotChatApps(botId, agent) : null
  const nextBlock =
    agent && (nextChatApps !== null || bot !== null)
      ? botRulesBlock(
          agent,
          bot,
          nextChatApps ?? (bot ? botConnectedChatApps(bot) : undefined),
          cliCommand
        )
      : block
  return { ...orcaRules, block: nextBlock, name: bot?.name ?? name }
}

/** `plan` with the block (or its changed lines) put first when the agent may not hold it, or only its
 *  receipt owed when the launch gave it. At least once: only a written receipt moves `held`, so an
 *  unwritten one (a crash, a takeover) sends the block again. */
export async function withBotRulesUpdate(
  known: BotTurnRules,
  /** The record's receipt now; when it moved from what this host knew (a rewind dropped it, an
   *  open set it), it is what the agent's context holds. */
  held: string | null | undefined,
  plan: StructuredAgentSessionTurnContextPlan | null,
  keep: (rules: BotTurnRules, sent?: boolean) => void,
  copies: BotRulesCopies = NO_BOT_RULES_COPIES,
  sessionId = '',
  /** The key of the rules a compaction just brought back with the opening instructions. */
  broughtBack?: string
): Promise<StructuredAgentSessionTurnContextPlan | null> {
  const moved = held !== undefined && held !== known.recorded
  const rules = moved ? { ...known, held, recorded: held } : known
  if (moved) {
    keep(rules)
  }
  const key = botRulesKey(rules)
  const send = rules.held !== key
  if (!send && rules.recorded === key) {
    return plan
  }
  const codex = rules.agent === 'codex'
  const inOpening = codex && rules.held === null && broughtBack === key
  const update = send
    ? inOpening
      ? BOT_RULES_IN_OPENING
      : await rulesUpdateText(rules, copies, sessionId)
    : null
  const withRules = (text?: string) => [update, text].filter(Boolean).join('\n\n')
  // Codex keeps every message through a compaction, but only the last standing instructions.
  const standing =
    codex && update
      ? { rest: plan?.text ?? '', ...plan?.standing, rules: update }
      : plan?.standing && { ...plan.standing, rest: withRules(plan.standing.rest) }
  return {
    ...plan,
    text: withRules(plan?.text),
    ...(standing ? { standing } : {}),
    instructionsKey: key,
    given: (receipt) => {
      plan?.given(receipt)
      if (receipt.instructionsRecorded) {
        keep({ ...rules, held: key, recorded: key }, send)
      }
    }
  }
}

/** Orca's Tools and Rules, under the bot's current name and connected chat apps, go first in a turn,
 *  where they outrank memory. */
export function botOrcaRulesTurn(
  currentBot: (botId: string, sessionId: string) => BotRulesOwner | null,
  copies: BotRulesCopies,
  update: (sessionId: string, fields: { orcaRules: BotTurnRules }) => void,
  /** Remembers that a send carried the rules, so one withdrawn before it ran can be taken back. */
  carry: (sessionId: string, id: string | undefined, sent: { orcaRules: true }) => void,
  currentBotChatApps?: (botId: string, agent: BotAgent) => readonly ChatAppSource[] | null
) {
  return (
    sessionId: string,
    entry: { botId: string; orcaRules: BotTurnRules; recovery?: { rules?: string } | null },
    held: string | null | undefined,
    plan: StructuredAgentSessionTurnContextPlan | null,
    id?: string
  ): Promise<StructuredAgentSessionTurnContextPlan | null> =>
    withBotRulesUpdate(
      resolvedBotTurnRules(
        entry.orcaRules,
        entry.botId,
        currentBot(entry.botId, sessionId),
        currentBotChatApps
      ),
      held,
      plan,
      (orcaRules, sent) => {
        update(sessionId, { orcaRules })
        if (sent) {
          carry(sessionId, id, { orcaRules: true })
        }
      },
      copies,
      sessionId,
      entry.recovery?.rules
    )
}
