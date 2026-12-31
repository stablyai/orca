// The second net under what a bot is told in a team Member's turn (`bot-writer-line.ts`): its own Orca
// commands that change it are refused, only when it is certain that Members alone wrote the turn.
// Anything less certain passes, so nobody who may change the bot is ever refused.
import type { Automation } from '#shared/automations/automation-definition'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { isAutomationWrite, memberMayNotRun } from '#shared/bots/sharing/member-refused-commands'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import {
  isOfAccount,
  savesWhatMembersMayNot
} from '../../../../../bots/team-share/teammate-automations'
import { memberMayCall } from '../../../../../bots/team-share/teammate-rules'
import type { BotWriteTurn } from '../../../../../bots/access/bot-owner-writes'
import { helperWorksFor } from '../../../../../bots/turns/bot-read-for'
import { teammateOf } from '../../../../../bots/turns/bot-turn-audience'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { isAgentRpcCaller, resolveRpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { InvalidArgumentError } from '../../../core'
import { readBotWriteTurn } from './write-turn'

type WriteTurn = BotWriteTurn['turn']

const writersOf = (turn: WriteTurn): BotRequestAsker[] => [...turn.askedBy, ...(turn.carried ?? [])]

/** The team Members among these people, by today's roles, with whoever lost the bot meanwhile, and
 *  whether nobody else is. */
function membersAmong(
  runtime: OrcaRuntimeService,
  botId: string,
  wrote: readonly BotRequestAsker[]
): { members: string[]; alone: boolean } {
  const { shareRoles } = runtime.parts.bots.records
  const ids = [...new Set(wrote.map((asker) => teammateOf(asker)?.accountId))]
  const members = ids.flatMap((accountId) =>
    accountId && shareRoles.mayOnlyUse({ botId, accountId }) ? [accountId] : []
  )
  return { members, alone: members.length > 0 && members.length === ids.length }
}

/** The team Members who alone wrote the chat's newest turn, or whom the mail that opened it is for; null
 *  when anyone else did or may have, and when it can't be read. */
async function onlyMembersOfTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<{ botId: string; members: string[] } | null> {
  const read = await readBotWriteTurn(runtime, sessionId, undefined).catch(() => null)
  if (!read) {
    return null
  }
  const { turn } = read
  if (!turn.reportFor && (turn.rootItemId === null || turn.readBack || turn.typedByUnnamed)) {
    return null
  }
  // The turn such mail reads back to is an earlier one, so who wrote that has no part in this.
  const { members, alone } = membersAmong(runtime, botId, turn.reportFor ?? writersOf(turn))
  return alone ? { botId, members } : null
}

/** The team Members a caller outside any bot's home works for alone, as whoever's turn started it. */
async function onlyMembersOfHelper(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  terminal: OrchestrationCompatibilityEvidence | undefined
): Promise<{ botId: string; members: string[] } | null> {
  const helper = await helperWorksFor(runtime, sessionId, terminal).catch(() => undefined)
  if (!helper?.bot) {
    return null
  }
  const { members, alone } = membersAmong(runtime, helper.bot.id, helper.asked)
  return alone ? { botId: helper.bot.id, members } : null
}

const SEVERAL_MEMBERS =
  'Several Members wrote in this turn, so Orca can’t tell whose automation this is. Ask whoever wants it to send that again on its own.'

/** Whom the mail that opened a turn is for comes before the earlier turn's writers it reads back to. */
function membersWithPart(runtime: OrcaRuntimeService, botId: string, turn: WriteTurn): string[] {
  const among = (people: readonly BotRequestAsker[]) => membersAmong(runtime, botId, people).members
  const mailed = among(turn.reportFor ?? [])
  return mailed.length > 0 ? mailed : among([...writersOf(turn), ...(turn.goesOn?.reportFor ?? [])])
}

/** A Member with any part in the chat's newest turn: an automation made in it is theirs, whoever else
 *  wrote. Throws when the turn can't be read or several Members wrote in it, so none is saved as the
 *  wrong person's. */
export async function memberInTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<{ accountId: string } | null> {
  const { shareRoles } = runtime.parts.bots.records
  const mayHaveTeam = !shareRoles.readable() || shareRoles.teamOf(botId)
  const read = mayHaveTeam && (await readBotWriteTurn(runtime, sessionId, undefined))
  const [accountId, ...others] = read ? membersWithPart(runtime, botId, read.turn) : []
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
 *  nothing read, for a call that changes no bot, that a person makes, or of a bot without a team. A session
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
  if (shareRoles.readable() && !bots.some(({ id }) => shareRoles.teamOf(id))) {
    return false
  }
  const written =
    sessionId && callingBot
      ? onlyMembersOfTurn(runtime, sessionId, callingBot.id)
      : onlyMembersOfHelper(runtime, sessionId, terminal)
  return written
    .then((wrote) => {
      // Who has the bot no more has nothing left that is theirs to do.
      const lostIt = wrote?.members.some(
        (accountId) => shareRoles.accessOf({ botId: wrote.botId, accountId }) !== 'member'
      )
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
        return write.bot?.botId !== wrote.botId || write.callerSessionId !== sessionId
      }
      const { bot } = runtime.parts.commands.automations.show(savedId)
      const movedTo = write.updates?.bot?.botId ?? bot?.botId
      return (
        movedTo !== bot?.botId ||
        // Another bot's isn't changed from here, theirs or not: they may have lost that one.
        bot?.botId !== wrote.botId ||
        // One saved for nobody is the owner's, whoever's chat it runs in.
        wrote.members.some((accountId) => !isOfAccount(bot, accountId))
      )
    })
    .catch(() => false)
}
