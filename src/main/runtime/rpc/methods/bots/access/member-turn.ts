// The second net under what a bot is told in a team Member's turn (`bot-writer-line.ts`): its own Orca
// commands that change it are refused, only when it is certain that Members, or people Orca
// doesn't know, alone wrote the turn.
// Anything less certain passes, so nobody who may change the bot is ever refused.
import type { Automation } from '#shared/automations/automation-definition'
import {
  accountOf,
  type BotRequestAsker,
  type BotRequestPerson
} from '#shared/bots/access/bot-acts-for'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { isAutomationWrite, memberMayNotRun } from '#shared/bots/sharing/member-refused-commands'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import {
  isTheirs,
  savesWhatMembersMayNot
} from '../../../../../bots/team-share/teammate-automations'
import { isWorkOf, workPersonOfSession } from '../../../../../bots/team-share/work-person'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { isChatSharedWith } from '../../../../../bots/team-share/bot-chat-shares'
import { memberMayCall } from '../../../../../bots/team-share/teammate-rules'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { isAgentRpcCaller, resolveRpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { InvalidArgumentError } from '../../../core'
import { readBotWriteTurn } from './write-turn'

/** `unnamed`: also somebody Orca can't name, who isn't the owner. */
type Held = { botId: string; people: BotRequestPerson[]; unnamed: boolean }

/** Whoever among these people may use the bot but not change it: its Members, by today's levels or when the turn started,
 *  whoever lost it meanwhile, and where there are Members anybody Orca knows no account of. `alone`: nobody else is. */
function heldAmong(
  runtime: OrcaRuntimeService,
  botId: string,
  wrote: readonly BotRequestAsker[],
  /** `membersAtStart` of the turn they wrote. */
  atStart: ReadonlySet<string> = new Set()
): Held & { alone: boolean } {
  const { shareRoles } = runtime.parts.bots.records
  const hasMembers = atStart.size > 0 || shareRoles.hasMembers(botId)
  const unnamed = wrote.filter((asker) => hasMembers && asker.kind === 'unknown' && asker.notOwner)
  const people = wrote.filter((asker): asker is BotRequestPerson => {
    if (asker.kind !== 'person' || asker.role === 'owner') {
      return false
    }
    const accountId = accountOf(asker, true)
    return accountId ? shareRoles.mayOnlyUse({ botId, accountId }, atStart) : hasMembers
  })
  const held = people.length + unnamed.length
  return { botId, people, unnamed: unnamed.length > 0, alone: held > 0 && held === wrote.length }
}

const membersAtStart = (runtime: OrcaRuntimeService, sessionId: string): ReadonlySet<string> =>
  runtime.parts.bots.botSessions.writerLines.membersAtStart(sessionId)

/** The people held to a Member's rule whose alone the chat's newest turn is (`BotActingTurn.wrote`); null
 *  when anyone else has or may have a part in it, and when it can't be read. */
async function onlyHeldOfTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<Held | null> {
  const read = await readBotWriteTurn(runtime, sessionId, undefined).catch(() => null)
  const held = heldAmong(runtime, botId, read?.turn.wrote ?? [], membersAtStart(runtime, sessionId))
  return held.alone ? held : null
}

/** Those a caller outside any bot's home works for alone, as whoever's turn started it. */
async function onlyHeldOfHelper(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  terminal: OrchestrationCompatibilityEvidence | undefined
): Promise<Held | null> {
  const { helperWorksFor } = await import('../../../../../bots/turns/bot-read-for')
  const helper = await helperWorksFor(runtime, sessionId, terminal).catch(() => undefined)
  const unnamed: BotRequestAsker[] = helper?.notOwner ? [{ kind: 'unknown', notOwner: true }] : []
  const held = helper?.bot && heldAmong(runtime, helper.bot.id, [...helper.asked, ...unnamed])
  return held?.alone ? held : null
}

/** Which chats a team's bot lists for its turn: null for all, when somebody who may see them all is
 *  known to have written it; else the asking chat, and those of the Members who wrote or shared with them. A helper outside
 *  any bot's home (no `botId`) gets a Member's alone only when it is known to work for them alone. */
export async function chatsOfMembersTurn(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  botId: string | undefined,
  terminal?: OrchestrationCompatibilityEvidence
): Promise<((chat: BotChatRow) => boolean) | null> {
  const { shareRoles } = runtime.parts.bots.records
  const seesOf = (people: readonly BotRequestPerson[]) => {
    const accounts = people.flatMap((person) => accountOf(person, true) ?? [])
    return (chat: BotChatRow) => {
      const person = chat.homeOf ?? workPersonOfSession(runtime, chat.id)
      return (
        chat.self ||
        accounts.some(
          (accountId) =>
            isWorkOf(person, { accountId }) || isChatSharedWith(runtime, chat.id, accountId)
        )
      )
    }
  }
  if (!sessionId || !botId) {
    const held = await onlyHeldOfHelper(runtime, sessionId, terminal)
    return held && seesOf(held.people)
  }
  const atStart = membersAtStart(runtime, sessionId)
  if (atStart.size === 0 && !shareRoles.mayHaveMembers(botId)) {
    return null
  }
  const read = await readBotWriteTurn(runtime, sessionId, undefined).catch(() => null)
  const wrote = read?.turn.wrote ?? []
  const { people } = heldAmong(runtime, botId, wrote, atStart)
  const held = new Set<BotRequestAsker>(people)
  if (wrote.some((asker) => asker.kind !== 'unknown' && !held.has(asker))) {
    return null
  }
  return seesOf(people)
}

/** Everyone held to a Member's rule with any part in the chat's newest turn. Throws when it can't be read. */
async function heldOf(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<Held> {
  const { shareRoles } = runtime.parts.bots.records
  const atStart = membersAtStart(runtime, sessionId)
  const read =
    (atStart.size > 0 || shareRoles.mayHaveMembers(botId)) &&
    (await readBotWriteTurn(runtime, sessionId, undefined))
  return heldAmong(runtime, botId, (read && read.turn.wrote) || [], atStart)
}

export const heldInTurn = async (...turn: Parameters<typeof heldOf>): Promise<boolean> => {
  const { people, unnamed } = await heldOf(...turn)
  return unnamed || people.length > 0
}

const SEVERAL_MEMBERS =
  'Several Members wrote in this turn, so Orca can’t tell whose automation this is. Ask whoever wants it to send that again on its own.'

/** A Member with any part in the chat's newest turn: an automation made in it is theirs, whoever else
 *  wrote. Throws when the turn can't be read or several Members wrote in it, so none is saved as the
 *  wrong person's. */
export async function memberInTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<{ accountId: string } | null> {
  const { people } = await heldOf(runtime, sessionId, botId)
  const [accountId, ...others] = new Set(people.flatMap((person) => accountOf(person, true) ?? []))
  if (others.length > 0) {
    throw new InvalidArgumentError(SEVERAL_MEMBERS)
  }
  return accountId ? { accountId } : null
}

type AutomationFields = Partial<Pick<Automation, 'bot' | 'on' | 'precheck'>>
type AutomationWrite = AutomationFields & {
  id?: string
  automationId?: string
  callerSessionId?: string
  updates?: AutomationFields
}

/** Whether to refuse a command a bot's chat, or a helper it started, runs in a Member's turn; false, with
 *  nothing read, for a call that changes no bot, that a person makes, or of a bot that has no Members. A session
 *  id names a chat only on its own host. */
export function memberTurnRefuses(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown,
  chat: string | undefined,
  transport: Partial<RpcDispatchStreamingOptions> = {},
  /** The terminal the call names itself by, for a helper that is no chat. */
  terminal?: OrchestrationCompatibilityEvidence
): Promise<boolean> | false {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission parsed these with the method's own schema, and only the fields automation methods declare are read.
  const write = (params ?? {}) as AutomationWrite
  const sessionId = chat ?? write.callerSessionId
  if (
    !(sessionId || terminal?.terminalHandle || terminal?.paneKey) ||
    !memberMayNotRun(method) ||
    // Their app checks whose automation it is; in a chat's turn that is read below.
    (memberMayCall(method) && !isAutomationWrite(method)) ||
    transport.pairedDeviceId !== undefined ||
    transport.plugin !== undefined ||
    !isAgentRpcCaller(resolveRpcCallerIdentity(transport))
  ) {
    return false
  }
  const { records } = runtime.parts.bots
  const callingBot = sessionId ? botOfSession(records, sessionId) : null
  const { shareRoles } = records
  const bots = callingBot ? [callingBot] : records.list()
  const wasMembers = sessionId !== undefined && membersAtStart(runtime, sessionId).size > 0
  if (!wasMembers && !bots.some(({ id }) => shareRoles.mayHaveMembers(id))) {
    return false
  }
  const written =
    sessionId && callingBot
      ? onlyHeldOfTurn(runtime, sessionId, callingBot.id)
      : onlyHeldOfHelper(runtime, sessionId, terminal)
  return written
    .then((wrote) => {
      // Who has the bot no more has nothing left that is theirs to do.
      const lostIt = wrote?.people.some((person) => {
        const accountId = accountOf(person, true)
        const access = accountId && shareRoles.accessOf({ botId: wrote.botId, accountId })
        return access === 'none' || access === 'paused'
      })
      if (lostIt) {
        return true
      }
      const savedId = write.id ?? write.automationId
      if (!wrote || !isAutomationWrite(method)) {
        return wrote !== null
      }
      if (savesWhatMembersMayNot(write)) {
        return true
      }
      if (savedId === undefined) {
        // One made here for this bot is saved as theirs, or not at all (`withCallerHome`).
        if (wrote.people.length === 0) {
          return true
        }
        return write.bot?.botId !== wrote.botId || write.callerSessionId !== sessionId
      }
      const { bot } = runtime.parts.commands.automations.show(savedId)
      const movedTo = write.updates?.bot?.botId ?? bot?.botId
      return (
        movedTo !== bot?.botId ||
        // Another bot's isn't changed from here, theirs or not: they may have lost that one.
        bot?.botId !== wrote.botId ||
        // One saved for nobody is the owner's, whoever's chat it runs in.
        wrote.unnamed ||
        wrote.people.some((person) => !isTheirs(bot, person, true))
      )
    })
    .catch(() => false)
}
