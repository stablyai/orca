// Whom a bot chat's turns are for, from Orca's acting-for record: the one place that decides what of
// the owner's a turn hears, and who it is told is asking.
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { BotAgent } from '../../../shared/bot-types'
import { actsForOwner, type BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import { inlineUntrusted, quotedFor } from '../../../shared/quoted-text-fence'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../access/bot-conversation-acts-for'
import type { BotLookAroundStore } from '../look-around/bot-look-around-store'

export type BotTurnTeammate = { accountId: string; name: string }

/** Who from the team the bot is shared with wrote in a turn. */
export type BotTurnTeam = { members: BotTurnTeammate[]; admins: BotTurnTeammate[] }

export type BotTurnAudience =
  | { kind: 'owner' }
  /** People the owner shared the bot with, by Orca account, however they asked (in Orca, or from
   *  a Slack login linked to that account); one each, in account order. */
  | { kind: 'teammates'; people: readonly BotTurnTeammate[] }
  /** Someone, or another app, on the bot's Who can ask without a linked Orca account, whichever connector they asked
   *  through (Slack, GitHub, Discord, Telegram, Feishu/Lark), alone or beside the owner. */
  | { kind: 'guests' }
  /** No teammate or guest and not only the owner (someone Orca can't name, a
   *  look-around run), or not recorded yet. */
  | { kind: 'other' }

/** What a turn hears besides its person's items: `ownerChats` the owner's other chats, `ownerWork`
 *  the bot's workers, and `ownerAsks` the owner's questions. */
export type BotTurnScope = { ownerChats: boolean; ownerWork: boolean; ownerAsks: boolean }

const NAME_CHARS = 80

export function botTurnScope(audience: BotTurnAudience): BotTurnScope {
  switch (audience.kind) {
    case 'owner':
      return { ownerChats: true, ownerWork: true, ownerAsks: true }
    case 'teammates':
      return { ownerChats: false, ownerWork: false, ownerAsks: false }
    case 'guests':
      return { ownerChats: false, ownerWork: true, ownerAsks: false }
    case 'other':
      return { ownerChats: true, ownerWork: true, ownerAsks: false }
  }
}

function teammatesLine(people: readonly BotTurnTeammate[], agent: BotAgent | undefined): string {
  const who = quotedNames(people, agent)
  return people.length === 1
    ? `[Orca: this chat is ${who}'s, a teammate your owner shared you with. Messages here are from ${who}, not your owner.]`
    : `[Orca: this chat is for ${who}, teammates your owner shared you with. Messages here are from them, not your owner.]`
}

/** The line naming who asks this turn's message: its typist when that isn't whom the chat is for
 *  (a teammate in the owner's chat or another's, the owner in a teammate's), else the chat's. */
export function botTurnAskerLine(
  audience: BotTurnAudience,
  typist: 'owner' | BotRequestAsker | null,
  agent?: BotAgent
): string | null {
  const chatLine = audience.kind === 'teammates' ? teammatesLine(audience.people, agent) : null
  if (typist === 'owner') {
    return audience.kind === 'teammates'
      ? `[Orca: this message is from your owner, in ${quotedNames(audience.people, agent)}'s chat.]`
      : chatLine
  }
  const teammate = typist ? teammateOf(typist) : null
  const chatIsTheirs =
    audience.kind === 'teammates' &&
    audience.people.length === 1 &&
    audience.people[0]!.accountId === teammate?.accountId
  return teammate && !chatIsTheirs
    ? `[Orca: this message is from ${quotedNames([teammate], agent)}, a teammate your owner shared you with, not your owner.]`
    : chatLine
}

/** What the bot is told beside who is asking when someone from the team wrote; null for anyone else. */
export function teamTurnLine(
  { members, admins }: BotTurnTeam,
  askInstead: readonly string[],
  owner: string | null,
  agent?: BotAgent
): string | null {
  const quoted = (name: string) => quotedFor(agent, inlineUntrusted(name, NAME_CHARS))
  const askOwner = owner ? quoted(owner) : 'your owner'
  if (members.length === 0) {
    return admins.length > 0
      ? `[Orca: ${quotedNames(admins, agent)} ${admins.length === 1 ? 'is an Admin' : 'are Admins'}, who may change your soul, memory and skills as your owner does. Connecting a service, who can ask, sharing and account-wide settings are your owner's alone. Asked for one of those, don't start it: tell them to ask ${askOwner}.]`
      : null
  }
  const ask = askInstead.map(quoted).join(' or ')
  return `[Orca: ${quotedNames(members, agent)} ${members.length === 1 ? 'is a Member' : 'are Members'}, who may use you but not change you. Asked to change your soul, memory, skills or settings, or to remember something, don't: tell them an Admin can, and to ask ${ask || 'one'}. Asked to change your connectors or who can ask, don't: tell them to ask ${askOwner}.]`
}

function quotedNames(people: readonly BotTurnTeammate[], agent: BotAgent | undefined): string {
  return people.map(({ name }) => quotedFor(agent, inlineUntrusted(name, NAME_CHARS))).join(', ')
}

/** The teammate an asker is, by Orca account: in Orca, or through a Slack login linked to it (as
 *  `shareOwnsChat` reads them); null for the owner or anyone else. */
export function teammateOf(asker: BotRequestAsker): BotTurnTeammate | null {
  if (asker.kind !== 'person' || asker.role === 'owner') {
    return null
  }
  const accountId =
    asker.source === 'orca' ? asker.userId : asker.source === 'slack' ? asker.viaAccount : undefined
  return accountId ? { accountId, name: asker.name ?? accountId } : null
}

/** From a chat's acting-for record, the same for every channel; undefined when Orca hasn't
 *  recorded one. A chat naming any teammate is theirs, never the owner's. */
export function botTurnAudienceOf(
  actsFor: readonly BotRequestAsker[] | undefined
): BotTurnAudience {
  if (!actsFor || actsFor.length === 0) {
    return { kind: 'other' }
  }
  if (actsForOwner(actsFor)) {
    return { kind: 'owner' }
  }
  const people = new Map<string, BotTurnTeammate>()
  for (const teammate of actsFor.map(teammateOf)) {
    if (teammate && !people.has(teammate.accountId)) {
      people.set(teammate.accountId, teammate)
    }
  }
  if (people.size > 0) {
    return {
      kind: 'teammates',
      people: [...people.values()].toSorted((a, b) => a.accountId.localeCompare(b.accountId))
    }
  }
  return actsFor.some((asker) => asker.kind === 'person' && asker.role !== 'owner')
    ? { kind: 'guests' }
    : { kind: 'other' }
}

export type BotTurnAudienceSources = BotConversationActsForSources & {
  lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
}

/** Each chat's audience; a chat's record is written once and never changes, so it is read once. */
export function createBotTurnAudience(
  sources: BotTurnAudienceSources
): (sessionId: string) => BotTurnAudience {
  const known = new Map<string, BotTurnAudience>()
  const recorded = (sessionId: string): BotTurnAudience => {
    const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
    const hit = known.get(root)
    if (hit) {
      return hit
    }
    const record = readBotConversationActsFor(sources, root)
    const audience = botTurnAudienceOf(record?.actsFor)
    // Not recorded yet: a later turn reads it again.
    if (record) {
      known.set(root, audience)
    }
    return audience
  }
  return (sessionId) => {
    // A read failure counts as nobody's, never the owner's.
    try {
      return sources.lookAround.botOfLook(sessionId) === null &&
        sources.lookAround.botOfTidyUp(sessionId) === null
        ? recorded(sessionId)
        : { kind: 'other' }
    } catch {
      return { kind: 'other' }
    }
  }
}
