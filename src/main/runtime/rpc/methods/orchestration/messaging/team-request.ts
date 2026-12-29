import { createHash } from 'node:crypto'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { createBotGroup, requireGroupBots } from '../../../../../bots/groups/bot-group-membership'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { ActingSender, ReceivingBot } from './bot-recipient'
import { sessionAddress } from './bot-request-conversation'

export async function teamRequest(
  runtime: OrcaRuntimeService,
  acting: ActingSender,
  caller: string | undefined | null,
  receiving: ReceivingBot,
  members: string[]
) {
  const { bot, turn } = acting
  if (
    !bot ||
    !caller ||
    caller !== acting.sessionId ||
    acting.worker ||
    acting.dispatchId ||
    bot.id !== receiving.bot.id ||
    isBotGroupMemberSession(caller) ||
    !turn.typedByOwner ||
    !turn.rootItemId ||
    turn.requestIds.length ||
    turn.readBack ||
    turn.automationRun ||
    turn.wokenAt ||
    members.length < 1 ||
    members.length > 31
  ) {
    throw new Error(
      'Only a direct owner goal in the CEO chat can start a team request with 1–31 specialists.'
    )
  }
  const ids = [bot.id, ...members.toSorted()]
  const groups = runtimeBotGroups(runtime)
  const check = () => {
    const team = runtime.parts.host.requireStore().getSettings().botTeam
    if (
      !team ||
      team.ceo !== bot.id ||
      !members.every((id) => team.members.includes(id)) ||
      botHomeOfChat(runtime, bot, caller) !== 'owner' ||
      requireGroupBots(groups, ids).some((b) => b.paused)
    ) {
      throw new Error(
        'The team changed or a member is unavailable. Check the roster before continuing.'
      )
    }
  }
  check()
  if (members.length === 1) {
    const target = requireGroupBots(groups, members)[0]
    return {
      checkTeam: check,
      receiving: { bot: target, via: 'alias' as const, chat: null, newChat: true },
      to: `bot:${target.id}`,
      brief:
        'Return the deliverable or blocker to your coordinator by replying to this request. Do not delegate further. Brief:\n'
    }
  }
  const key = createHash('sha256')
    .update(JSON.stringify([caller, turn.rootItemId]))
    .digest('hex')
  const id = `team-${key}`
  const group = await runKeyedSerializedOperation(groups.queues, id, async () => {
    check()
    return groups.db.botGroups.records.botGroupExists(id)
      ? groups.store.get(id)
      : createBotGroup(groups, { botIds: ids, name: `Task ${key.slice(0, 8)}` }, { id, check })
  })
  const seat = group.members[0]?.sessionId
  const checkTeam = () => {
    check()
    const room = groups.store.get(id)
    if (
      room.revision !== 1 ||
      room.remoteMembers?.length ||
      room.members.length !== ids.length ||
      room.members.some((m, i) => m.botId !== ids[i]) ||
      room.members[0]?.sessionId !== seat
    ) {
      throw new Error('This goal already has a different team. No message was sent.')
    }
  }
  checkTeam()
  if (!seat || !isOrcaSessionId(seat)) {
    throw new Error('The CEO seat is unavailable.')
  }
  return {
    checkTeam,
    receiving: { bot, via: 'address' as const, chat: seat },
    to: sessionAddress(seat),
    brief: `Coordinate this task in this room. Send a targeted orchestration question to each of ${JSON.stringify(ids.slice(1))} by bot ID without --chat. Never create another team. Track replies and follow up on blockers. Reply to the originating request by orchestration reply --id with one synthesis or necessary decision. Do not contact the owner separately. Brief:\n`
  }
}
