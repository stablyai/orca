// A turn of a shared bot that a team Member wrote in: the bot works in it as for anyone, but nothing in
// it changes the bot. The bot is told so (`teamTurnLine`), and its own Orca commands are refused here.
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { Automation } from '#shared/automations/automation-definition'
import type { BotMemberRefusal } from '#shared/bots/sharing/bot-share-role'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readBotConversationActsFor } from '../../../../../bots/access/bot-conversation-acts-for'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botMemberRefusal } from '../../../../../bots/team-share/bot-member-refusal'
import {
  memberMayCall,
  TEAMMATE_ACCOUNT_WIDE,
  teammateMethodClass
} from '../../../../../bots/team-share/teammate-rules'
import { workPersonOfAutomation } from '../../../../../bots/team-share/work-person'
import {
  teammateOf,
  type BotTurnTeam,
  type BotTurnTeammate
} from '../../../../../bots/turns/bot-turn-audience'
import { sameSession } from '../../../../../bots/turns/bot-turn-for'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import { resolveOrcaSessionParty } from '../../../../orchestration/addressing/orchestration-party'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { isAgentRpcCaller, resolveRpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcMethod, RpcRequest, RpcStreamingMethod } from '../../../core'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { withCallerHome } from '../../automations/runs-in-caller-chat'
import { creatorSession } from '../../orchestration/messaging/bot-recipient'
import { readBotWriteTurn } from './write-turn'

/** The Members who wrote in the chat's running turn, the one `opening` starts, or the one that ran at
 *  that time, by today's roles: not whom its chat is merely for, as an Admin in a Member's chat is an Admin. `admins`: the team's owners
 *  and admins, when nobody else wrote in it. */
export async function teamInTurn(
  runtime: OrcaRuntimeService,
  { id: botId, shares }: Pick<Bot, 'id' | 'shares'>,
  sessionId: string,
  opening?: AgentJournalMessageItem | number
): Promise<BotTurnTeam> {
  // Shared with no one, nor was when this chat began: nobody to look for.
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  if (!shares && !readBotConversationActsFor(runtime, root)?.actsFor.some(teammateOf)) {
    return { members: [], admins: [] }
  }
  const turn = (await readBotWriteTurn(runtime, sessionId, undefined, opening))?.turn
  if (!turn) {
    return { members: [], admins: [] }
  }
  // Someone Orca can't name wrote in it: they may be whom the chat is for, so those count too.
  const wrote = turn.askedBy.some((asker) => asker.kind === 'unknown')
    ? turn.askers
    : [...turn.askedBy, ...(turn.carried ?? [])]
  const { shareRoles } = runtime.parts.bots.records
  // Someone whose share ended or is paused may change it no more than a Member.
  const isMember = (accountId: string) => shareRoles.accessOf({ botId, accountId }) !== 'full'
  const team = wrote.map(teammateOf)
  const people = new Map(team.flatMap((person) => (person ? [[person.accountId, person]] : [])))
  const members = [...people.values()].filter(({ accountId }) => isMember(accountId))
  // Several people's queued messages sent as one name nobody, so a Member may be among them.
  if (
    members.length === 0 &&
    turn.typedByUnnamed &&
    shares?.some((share) => share.kind === 'account' && isMember(share.accountId))
  ) {
    members.push({ accountId: '', name: 'Someone here' })
  }
  const allAdmins =
    members.length === 0 &&
    team.every((person) => person && shareRoles.roleOf({ botId, accountId: person.accountId }))
  return { members, admins: allAdmins ? [...people.values()] : [] }
}

/** `bots.` methods no teammate's app calls that a bot's work needs, and that leave the bot as it is.
 *  Any other is refused in a Member's turn, so a new one is until it is named here. */
const BOT_WORK_METHODS: ReadonlySet<string> = new Set([
  'bots.asks',
  'bots.chats.close',
  'bots.chats.open',
  'bots.connectors',
  'bots.items.add',
  'bots.items.cancel',
  'bots.items.comment',
  'bots.items.done',
  'bots.items.link',
  'bots.items.list',
  'bots.items.reassign',
  'bots.items.set',
  'bots.items.show',
  'bots.work.forget',
  'bots.work.list'
])

const AUTOMATION_WRITES: ReadonlySet<string> = new Set([
  'automation.cancelRun',
  'automation.create',
  'automation.delete',
  'automation.rerun',
  'automation.runNow',
  'automation.update'
])

type Method = Pick<RpcMethod | RpcStreamingMethod, 'name' | 'permission'>

/** Whether a method changes a bot, its connectors, or this computer's accounts, settings or skills. */
export function changesBot({ name, permission }: Method): boolean {
  if (memberMayCall(name) || BOT_WORK_METHODS.has(name)) {
    return false
  }
  return (
    /^(bots|webhooks)\./.test(name) ||
    // Gmail, Calendar and Drive are work; the accounts behind them are connectors.
    (name.startsWith('google.') &&
      (TEAMMATE_ACCOUNT_WIDE.has(name) || teammateMethodClass(name) !== 'refused')) ||
    permission === 'accounts-admin' ||
    permission === 'settings-write' ||
    permission === 'skills-admin'
  )
}

type MemberTurnCaller = Partial<RpcDispatchStreamingOptions> & {
  evidence: RpcRequest['orchestrationCompatibilityEvidence']
}

type AutomationWrite = {
  id?: string
  automationId?: string
  callerSessionId?: string
  bot?: AutomationBotTarget
  once?: Automation['once']
  updates?: Pick<Partial<Automation>, 'bot' | 'once'>
}

type Refusal = { message: string; data: BotMemberRefusal }

/** The refusal for a command a bot's chat runs in a Member's turn; null, with nothing read, for a call
 *  that changes no bot or that a person makes. A session id names a chat only on its own host. */
export function memberTurnRefusal(
  runtime: OrcaRuntimeService,
  method: Method,
  params: unknown,
  { evidence, ...transport }: MemberTurnCaller
): Promise<Refusal | null> | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission parsed these with the method's own schema, and only the fields automation methods declare are read.
  const write = (params ?? {}) as AutomationWrite
  const automation = AUTOMATION_WRITES.has(method.name)
  const sessionId = evidence?.agentSessionId ?? write.callerSessionId
  const caller = sessionId ?? evidence?.terminalHandle ?? evidence?.paneKey
  return (automation || changesBot(method)) &&
    caller &&
    transport.pairedDeviceId === undefined &&
    transport.plugin === undefined &&
    isAgentRpcCaller(resolveRpcCallerIdentity(transport))
    ? refusalInTurn(runtime, { ...evidence, agentSessionId: sessionId }, automation ? write : null)
    : null
}

async function refusalInTurn(
  runtime: OrcaRuntimeService,
  caller: NonNullable<MemberTurnCaller['evidence']>,
  write: AutomationWrite | null
): Promise<Refusal | null> {
  const worker = startingTurn(runtime, caller)
  for (const chat of worker?.chats ?? [caller.agentSessionId ?? '']) {
    const bot = botOfSession(runtime.parts.bots.records, chat)
    const members = bot ? (await teamInTurn(runtime, bot, chat, worker?.at)).members : []
    // A worker's automation would run as the owner's, so none is a Member's.
    const own = !worker && write
    if (
      bot &&
      members.length > 0 &&
      !(own && isMembersAutomation(runtime, bot.id, members, chat, own))
    ) {
      return botMemberRefusal(runtime, bot.id)
    }
  }
  return null
}

/** For a worker, however deep, and after it reported: the chat that started it, with those a /clear
 *  continued it in, and when. A worker may change the bot no more than who asked for it. */
function startingTurn(
  runtime: OrcaRuntimeService,
  { agentSessionId, terminalHandle, paneKey }: NonNullable<MemberTurnCaller['evidence']>
): { chats: readonly string[]; at: number } | null {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const worker =
    agentSessionId && isOrcaSessionId(agentSessionId)
      ? resolveOrcaSessionParty(agentSessionId, db)
      : { address: terminalHandle ?? '', paneKey: paneKey ?? null }
  const { sessionId, startedAt } = creatorSession(db, worker, true)
  if (!sessionId || !startedAt) {
    return null
  }
  const { lineage } = resolveLineageRunningSession(readAgentSessionRecordStore(), sessionId)
  // Stored in whole seconds, so up to the end of that one.
  return { chats: lineage, at: Date.parse(exposeUtcTimestamp(startedAt) ?? '') + 1000 }
}

/** Whether every automation a call names is a Member's own, or a one-time wait of this chat: the bot's
 *  way to finish what was asked. */
function isMembersAutomation(
  runtime: OrcaRuntimeService,
  botId: string,
  members: readonly BotTurnTeammate[],
  sessionId: string,
  { id, automationId, bot, once, updates }: AutomationWrite
): boolean {
  const savedId = id ?? automationId
  const saved = savedId === undefined ? null : runtime.showAutomation(savedId)
  const named: Pick<Automation, 'bot' | 'once'>[] = saved
    ? [saved, { ...saved, ...updates }]
    : // As `automation.create` places it: with no chat named, one for this bot is this chat's.
      [
        {
          once,
          bot:
            bot?.botId === botId
              ? withCallerHome(runtime, sessionId, { chat: { sessionId }, ...bot })
              : bot
        }
      ]
  return named.every((entry) => {
    const person = workPersonOfAutomation(runtime, entry.bot)
    return (
      (person !== 'owner' && members.some((member) => member.accountId === person.accountId)) ||
      (entry.once !== undefined &&
        entry.bot?.chat !== undefined &&
        sameSession(entry.bot.chat.sessionId, sessionId))
    )
  })
}
