// What a bot is told about whoever from its team writes: a Member uses it and doesn't change it, an
// Admin may. This line is the rule; the check of the bot's own commands (`member-turn.ts`) is a second net.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { BoundedMap } from '#shared/collections/bounded-map'
import { inlineUntrusted, quotedFor } from '#shared/quoted-text-fence'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotWriteTurn } from '../access/bot-owner-writes'
import { hostOwnerName } from '../team-share/bot-share-scoped-view'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../chats/bot-session-tabs'
import { botSessionAgent } from './bot-preamble'
import { teammateOf } from './bot-turn-audience'

export type BotWriterLines = {
  /** The line to go ahead of `message`, if any. `joins`: it is added to the running turn, which a
   *  Member anywhere in it holds to their rule. */
  line: (
    sessionId: string,
    message: AgentJournalMessageItem,
    joins: boolean
  ) => Promise<{ text: string; given: () => void } | null>
  /** The agent starts over, forgot, or may never have got the last line. */
  forget: (sessionId: string) => void
}

type Kind = 'member' | 'admin' | 'unsure' | 'anyone'
type Writers = { kind: Kind; people: [accountId: string, name: string][] }

const keyOf = ({ kind, people }: Writers): string =>
  JSON.stringify([kind, ...people.map(([accountId]) => accountId).toSorted()])

export function createBotWriterLines(runtime: OrcaRuntimeService): BotWriterLines {
  // What each running agent was last told, so a line goes once, and again when who writes changes.
  const told = new BoundedMap<string, string>({ maxEntries: 500 })
  const { records } = runtime.parts.bots
  const readTurn = async (sessionId: string, opening?: AgentJournalMessageItem) => {
    const { readBotWriteTurn } = await import('../../runtime/rpc/methods/bots/access/write-turn')
    const read = await readBotWriteTurn(runtime, sessionId, undefined, opening)
    return read && read.turn.rootItemId !== null ? read : null
  }

  function writersOf(botId: string, turns: readonly BotWriteTurn[]): Writers {
    const { shareRoles } = records
    const wrote = turns.flatMap(({ turn }) => [...turn.askedBy, ...(turn.carried ?? [])])
    const team = wrote.flatMap((asker): { person: [string, string]; member: boolean }[] => {
      const { accountId, name } = teammateOf(asker) ?? {}
      const role = accountId && shareRoles.teamRoleNow({ botId, accountId })
      return accountId && role
        ? [{ person: [accountId, name ?? ''], member: role === 'member' }]
        : []
    })
    const of = (member: boolean) => [
      ...new Map(team.flatMap((entry) => (entry.member === member ? [entry.person] : [])))
    ]
    if (of(true).length > 0) {
      return { kind: 'member', people: of(true) }
    }
    const members = shareRoles.teamOf(botId)?.people.some(({ role }) => role === 'member')
    if (members && turns.some(({ turn }) => turn.typedByUnnamed)) {
      return { kind: 'unsure', people: [] }
    }
    return { kind: of(false).length > 0 ? 'admin' : 'anyone', people: of(false) }
  }

  return {
    forget: (sessionId) => void told.delete(sessionId),
    line: async (sessionId, message, joins) => {
      const before = told.get(sessionId)
      const bot = botOfSession(records, sessionId)
      if (!bot || (before === undefined && !records.shareRoles.teamOf(bot.id))) {
        return null
      }
      // Orca's own message, such as a continue after a restart, goes on for whoever wrote before it.
      const { typedBy, asker, from, automationRun, memorySource } = message
      const orcas = !(typedBy ?? asker ?? from ?? automationRun ?? memorySource)
      const opened = orcas ? null : await readTurn(sessionId, message)
      const running = joins || orcas || before === undefined ? await readTurn(sessionId) : null
      const turns = [opened, joins || orcas ? running : null].filter((turn) => turn !== null)
      // Nobody wrote a worker's report.
      if (turns.length === 0 || (!orcas && !opened)) {
        return null
      }
      const writers = writersOf(bot.id, turns)
      const key = keyOf(writers)
      if (writers.kind === 'anyone') {
        // After a restart, what the agent was told is about the last turn.
        if ((before ?? keyOf(running ? writersOf(bot.id, [running]) : writers)) === key) {
          told.set(sessionId, key)
          return null
        }
        // Somebody Orca can't name lifts nothing.
        if (turns.some(({ turn }) => turn.typedByUnnamed)) {
          return null
        }
      }
      if (key === before) {
        return null
      }
      const provider = readAgentSessionRecordStore()?.getRecord(sessionId)?.provider
      // An email some account has for a name never goes into a bot's words.
      const quoted = (names: readonly (string | null)[]) =>
        names.flatMap((name) =>
          name?.trim() && !name.includes('@')
            ? [quotedFor(botSessionAgent(bot.agent, provider), inlineUntrusted(name, 80))]
            : []
        )
      // Outside Orca the bot may repeat it to anyone, so it names nobody else.
      const outside = turns.some((turn) => turn.inConversation)
      const owner = outside ? null : hostOwnerName()
      const admins = outside ? [] : quoted(records.shareRoles.adminNames(bot.id, owner))
      return {
        text: writerText(writers.kind, {
          who: quoted(writers.people.map(([, name]) => name)).join(' and ') || 'whoever wrote this',
          owner: quoted([owner])[0] ?? 'your owner',
          admins: admins.join(' or ') || 'your owner or an Admin',
          now: turns.every(({ turn }) => actsForOwner(turn.askedBy))
            ? 'your owner'
            : 'somebody else'
        }),
        given: () => told.set(sessionId, key)
      }
    }
  }
}

function writerText(kind: Kind, names: Record<'who' | 'owner' | 'admins' | 'now', string>): string {
  switch (kind) {
    case 'member':
      return `[Orca: a Member writes here: ${names.who}. A Member may use you but not change you. This holds for the whole turn, whoever else writes in it. Asked to change your soul, memory, skills, settings or somebody else's automation, or to remember something, don't: tell them an Admin can, and to ask ${names.admins}. Asked to change your connectors or who can ask, don't: tell them to ask ${names.owner}.]`
    case 'admin':
      return `[Orca: an Admin writes here: ${names.who}. An Admin may change your soul, memory and skills as your owner does. Connecting a service, who can ask, sharing and account-wide settings are your owner's alone. Asked for one of those, don't start it: tell them to ask ${names.owner}.]`
    case 'unsure':
      return `[Orca: several people may have written this message, and Orca can't say who. If it asks to change your soul, memory, skills or settings, or to remember something, first ask who wants it: a Member may not have you do that.]`
    case 'anyone':
      return `[Orca: this message is from ${names.now}. What Orca said about who wrote before no longer counts.]`
  }
}
