// Orca's Tools and Rules a running bot chat should have, with the bot's name, against what its
// provider context holds. The block is the host's own: a newer build's reaches a chat on its first
// turn under that build, and a rename on the next turn of each chat. When this host kept the text the
// chat's provider conversation was opened with, only the lines that differ from it go: that text sits
// in the conversation's prompt, which compaction keeps, so each update stands on its own.

import { diffArrays } from 'diff'
import type { BotAgent } from '../../shared/bot-types'
import { formatBotRulesText, formatBotRulesUpdate } from '../../shared/bots/bot-rules-update-text'
import { botConnectedChatApps, type ChatAppSource } from '../../shared/connectors/chat-app-registry'
import type { StructuredAgentInstructionsReplacedAfterOpen } from '../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { StructuredAgentSessionTurnContextPlan } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { botTurnFingerprint as fingerprint } from './bot-turn-memory-update'
import { botRulesBlock, type BotRulesOwner } from './bot-preamble'
import { type BotRulesCopies, NO_BOT_RULES_COPIES } from './bot-rules-copies'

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

/** Counts non-blank lines within each `## ` heading section so `Add:` anchors are checked for uniqueness. */
function sectionLineCounts(text: string): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>()
  let heading = ''
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      continue
    }
    if (line.startsWith('## ')) {
      heading = line
      continue
    }
    let section = counts.get(heading)
    if (!section) {
      section = new Map()
      counts.set(heading, section)
    }
    section.set(line, (section.get(line) ?? 0) + 1)
  }
  return counts
}

/** The lines of `now` that differ from `had`, each run under its heading; null when that is not
 *  under half of `now` whole, only blank lines differ, a line moved, an insertion cannot be
 *  uniquely anchored in its section, or a replaced or removed line repeats in its section. */
function rulesChange(had: string, now: string): string | null {
  const changes = diffArrays(had.split('\n'), now.split('\n'))
  const counts = sectionLineCounts(had)
  const parts: string[] = []
  const allRemoved = new Set<string>()
  const allAdded = new Set<string>()
  let heading: string | null = null
  let said: string | null = null
  let lastUnchanged: string | null = null
  let removed: string[] = []
  let added: string[] = []
  let ambiguous = false
  const isUniqueInSection = (line: string | null): line is string =>
    line !== null && (counts.get(heading ?? '')?.get(line) ?? 0) === 1
  // `Replace:` and `Remove:` name a line by its text, so a line the section holds twice is ambiguous.
  const repeatsInSection = (line: string): boolean =>
    (counts.get(heading ?? '')?.get(line) ?? 0) > 1
  const nextUnchangedInSection = (fromIndex: number): string | null => {
    for (let i = fromIndex; i < changes.length; i += 1) {
      if (changes[i].added || changes[i].removed) {
        continue
      }
      for (const line of changes[i].value) {
        if (line.trim() === '') {
          continue
        }
        return line.startsWith('## ') ? null : line
      }
    }
    return null
  }
  const flush = (nextIndex: number): void => {
    if (removed.length > 0 || added.length > 0) {
      if (heading !== null && heading !== said) {
        parts.push(heading)
        said = heading
      }
      if (removed.some(repeatsInSection)) {
        ambiguous = true
      }
      if (removed.length > 0 && added.length > 0) {
        parts.push('Replace:', ...removed, 'With:', ...added)
      } else if (removed.length > 0) {
        parts.push('Remove:', ...removed)
      } else if (isUniqueInSection(lastUnchanged)) {
        parts.push('After:', lastUnchanged, 'Add:', ...added)
      } else {
        const after = nextUnchangedInSection(nextIndex)
        if (isUniqueInSection(after)) {
          parts.push('Before:', after, 'Add:', ...added)
        } else {
          ambiguous = true
        }
      }
      for (const line of removed) {
        allRemoved.add(line)
      }
      for (const line of added) {
        allAdded.add(line)
      }
    }
    removed = []
    added = []
  }
  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i]
    const lines = change.value.filter((line) => line.trim() !== '')
    if (change.added) {
      added.push(...lines)
    } else if (change.removed) {
      removed.push(...lines)
    } else {
      flush(i)
      for (const line of lines) {
        if (line.startsWith('## ')) {
          heading = line
          lastUnchanged = null
        } else {
          lastUnchanged = line
        }
      }
    }
  }
  flush(changes.length)
  if (ambiguous || [...allRemoved].some((line) => allAdded.has(line))) {
    return null
  }
  const text = parts.join('\n')
  return parts.length > 0 && text.length * 2 < now.length ? text : null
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
  /** The key the agent holds, as far as Orca knows; null: unknown, so the next turn sends it. */
  held: string | null
  /** The session's receipt as this host last knew it. */
  recorded: string | null
  rebuilt: boolean
  replacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
}

export function botLaunchedTurnRules(launch: BotLaunchedRules): BotTurnRules {
  const { block, agent, name, delivered, recorded, rebuilt, replacedAfterOpen } = launch
  return {
    block,
    ...(agent ? { agent } : {}),
    name,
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
  const { agent, block, name } = orcaRules
  const nextChatApps = currentBotChatApps && agent ? currentBotChatApps(botId, agent) : null
  const nextBlock =
    agent && (nextChatApps !== null || bot !== null)
      ? botRulesBlock(agent, bot, nextChatApps ?? (bot ? botConnectedChatApps(bot) : undefined))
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
  keep: (rules: BotTurnRules) => void,
  copies: BotRulesCopies = NO_BOT_RULES_COPIES,
  sessionId = ''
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
  const update = send ? await rulesUpdateText(rules, copies, sessionId) : null
  return {
    ...plan,
    text: [...(update ? [update] : []), ...(plan?.text ? [plan.text] : [])].join('\n\n'),
    instructionsKey: key,
    given: (receipt) => {
      plan?.given(receipt)
      if (receipt.instructionsRecorded) {
        keep({ ...rules, held: key, recorded: key })
      }
    }
  }
}

/** Orca's Tools and Rules, under the bot's current name and connected chat apps, go first in a turn,
 *  where they outrank memory. */
export function botOrcaRulesTurn(
  currentBot: (botId: string) => BotRulesOwner | null,
  copies: BotRulesCopies,
  update: (sessionId: string, fields: { orcaRules: BotTurnRules }) => void,
  currentBotChatApps?: (botId: string, agent: BotAgent) => readonly ChatAppSource[] | null
) {
  return (
    sessionId: string,
    entry: { botId: string; orcaRules: BotTurnRules },
    held: string | null | undefined,
    plan: StructuredAgentSessionTurnContextPlan | null
  ): Promise<StructuredAgentSessionTurnContextPlan | null> =>
    withBotRulesUpdate(
      resolvedBotTurnRules(
        entry.orcaRules,
        entry.botId,
        currentBot(entry.botId),
        currentBotChatApps
      ),
      held,
      plan,
      (orcaRules) => update(sessionId, { orcaRules }),
      copies,
      sessionId
    )
}
