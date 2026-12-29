// The second net under what a bot is told in a team Member's turn (`bot-writer-line.ts`): its own Orca
// commands that change it are refused, only when it is certain that Members alone wrote the turn.
// Anything less certain passes, so nobody who may change the bot is ever refused.
import type { Automation } from '#shared/automations/automation-definition'
import { botGroupRoomSeatOfTarget } from '#shared/bots/groups/bot-group'
import { isAutomationWrite, memberMayNotRun } from '#shared/bots/sharing/member-refused-commands'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { memberMayCall } from '../../../../../bots/team-share/teammate-rules'
import type { BotWriteTurn } from '../../../../../bots/access/bot-owner-writes'
import { teammateOf } from '../../../../../bots/turns/bot-turn-audience'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { isAgentRpcCaller, resolveRpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { InvalidArgumentError } from '../../../core'
import { readBotWriteTurn } from './write-turn'

/** The team Members among a turn's writers, by today's roles, and whether nobody else wrote in it. */
function membersAmong(
  runtime: OrcaRuntimeService,
  botId: string,
  turn: BotWriteTurn['turn']
): { members: string[]; alone: boolean } {
  const { shareRoles } = runtime.parts.bots.records
  const wrote = [...turn.askedBy, ...(turn.carried ?? [])]
  const ids = [...new Set(wrote.map((asker) => teammateOf(asker)?.accountId))]
  const members = ids.flatMap((accountId) =>
    accountId && shareRoles.teamRoleNow({ botId, accountId }) === 'member' ? [accountId] : []
  )
  return { members, alone: members.length > 0 && members.length === ids.length }
}

/** The team Members who alone wrote the chat's newest turn; null when anyone else did or may have, and
 *  when it can't be read. */
async function onlyMembersOfTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<{ botId: string; members: string[] } | null> {
  const read = await readBotWriteTurn(runtime, sessionId, undefined).catch(() => null)
  if (!read || read.turn.rootItemId === null || read.turn.readBack || read.turn.typedByUnnamed) {
    return null
  }
  const { members, alone } = membersAmong(runtime, botId, read.turn)
  return alone ? { botId, members } : null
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
  const { shareRoles } = runtime.parts.bots.records
  const read = shareRoles.teamOf(botId) && (await readBotWriteTurn(runtime, sessionId, undefined))
  const [accountId, ...others] = read ? membersAmong(runtime, botId, read.turn).members : []
  if (others.length > 0) {
    throw new InvalidArgumentError(SEVERAL_MEMBERS)
  }
  return accountId ? { accountId } : null
}

/** Whether a Member (or unnamed device) wrote in the newest turn; fails closed on team bots. */
export async function turnHasTeamMember(
  runtime: OrcaRuntimeService,
  sessionId: string,
  botId: string
): Promise<boolean> {
  const team = runtime.parts.bots.records.shareRoles.teamOf(botId)
  const read = team && (await readBotWriteTurn(runtime, sessionId, undefined))
  return Boolean(
    team &&
    (!read ||
      membersAmong(runtime, botId, read.turn).members.length > 0 ||
      (read.turn.typedByUnnamed && team.people.some(({ role }) => role === 'member')))
  )
}

type AutomationFields = Partial<Pick<Automation, 'bot' | 'on' | 'precheck'>>
type AutomationWrite = AutomationFields & {
  id?: string
  automationId?: string
  callerSessionId?: string
  updates?: AutomationFields
}

/** Whether to refuse a command a bot's chat runs in a Member's turn; false, with nothing read, for a
 *  call that changes no bot, that a person makes, or of a bot without a team. A session id names a chat only on its own host. */
export function memberTurnRefuses(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown,
  chat: string | undefined,
  transport: Partial<RpcDispatchStreamingOptions> = {}
): Promise<boolean> | false {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission parsed these with the method's own schema, and only the fields automation methods declare are read.
  const write = (params ?? {}) as AutomationWrite
  const sessionId = chat ?? write.callerSessionId
  if (
    !sessionId ||
    !memberMayNotRun(method) ||
    memberMayCall(method) ||
    transport.pairedDeviceId !== undefined ||
    transport.plugin !== undefined ||
    !isAgentRpcCaller(resolveRpcCallerIdentity(transport))
  ) {
    return false
  }
  const { records } = runtime.parts.bots
  const callingBot = botOfSession(records, sessionId)
  if (!callingBot || !records.shareRoles.teamOf(callingBot.id)) {
    return false
  }
  return onlyMembersOfTurn(runtime, sessionId, callingBot.id)
    .then((wrote) => {
      const savedId = write.id ?? write.automationId
      if (!wrote || !isAutomationWrite(method)) {
        return wrote !== null
      }
      // Nor one with a check command, which would not run (`botPrecheckRefusal`).
      if (write.precheck || write.updates?.precheck) {
        return true
      }
      // Nor one that makes a new webhook, which an empty id asks for.
      if ([write, write.updates].some((made) => made?.on?.some(({ id }) => id === ''))) {
        return true
      }
      if (botGroupRoomSeatOfTarget(write.bot) || botGroupRoomSeatOfTarget(write.updates?.bot)) {
        return true
      }
      if (savedId === undefined) {
        // One made here for this bot is saved as theirs, or not at all (`withCallerHome`).
        return write.bot?.botId !== wrote.botId || write.callerSessionId !== sessionId
      }
      const { bot } = runtime.parts.commands.automations.show(savedId)
      const movedTo = write.updates?.bot?.botId ?? bot?.botId
      return (
        Boolean(botGroupRoomSeatOfTarget(bot)) ||
        movedTo !== bot?.botId ||
        // One saved for nobody is the owner's, whoever's chat it runs in.
        wrote.members.some((accountId) => accountId !== bot?.home)
      )
    })
    .catch(() => false)
}
