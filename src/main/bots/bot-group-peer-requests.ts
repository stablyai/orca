import {
  botGroupLatestOperation,
  botGroupOrcaContinue,
  botGroupSendOperation,
  isBotGroupMemberSession,
  type BotGroup,
  type BotGroupMember
} from '../../shared/bots/bot-group'
import { startsBotGroupRequest, type BotGroupPeerScope } from '../../shared/bots/bot-group-schema'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { StructuredMailboxPointerHost } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { requireStructuredHost } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotActingTurn } from './bot-request-asker'
import { mailRoot, mailTurnRan, ownRequestMail, peerAskTurn, rootOf } from './bot-group-mail-root'
import { isBotAnswer } from './bot-group-remote-answers'

export type GroupPeerScope = NonNullable<Awaited<ReturnType<typeof groupPeerScope>>>

const activeAt = (group: BotGroup, sessionId: string, rootSequence: number) =>
  group.members.some(
    (member) =>
      member.sessionId === sessionId && (member.stoppedThroughSequence ?? 0) < rootSequence
  )

/** The human request the member's turn that sends a peer question serves, read from that turn as
 *  the send captured it, never from whichever turn runs by the time it is checked. */
export async function groupPeerScope(
  groups: BotGroupRuntime,
  sessionId: string,
  targetBotId: string,
  sending: Pick<BotActingTurn, 'rootItemId' | 'turnItemId'>
) {
  if (!isBotGroupMemberSession(sessionId)) {
    return null
  }
  const found = groups.store.memberOf(sessionId)
  if (!found) {
    throw new Error('This bot is no longer in the group.')
  }
  const { group, member: source, threadId } = found
  const target = group.members.find((member) => member.botId === targetBotId)
  if (!target) {
    throw new Error('Group peer requests must address a current member of this group.')
  }
  const reads = await (await requireStructuredHost(groups.runtime)).journalReads(sessionId)
  const submission = await reads.acceptedSendOfRow(sending.rootItemId)
  const sent = sending.turnItemId
    ? await turnGroupOperation(groups, sessionId, reads, sending.turnItemId)
    : null
  // A turn Orca's own continue opened serves the room request its sending turn continues.
  const operationId =
    submission && (botGroupOrcaContinue(submission) ? sent : botGroupSendOperation(submission))
  const message = operationId ? groups.store.operationMessage(operationId) : null
  const turn = message?.turns.find(
    (turn) => turn.operationId === operationId && turn.sessionId === sessionId
  )
  const root = message ? rootOf(message) : null
  if (!root || !turn || !activeAt(group, sessionId, root.rootSequence)) {
    throw new Error('The original group request is stopped or cannot be verified.')
  }
  const original = groups.store.message(root.rootRequestId)
  if (
    !original ||
    original.groupId !== group.id ||
    original.threadId !== threadId ||
    !startsBotGroupRequest(original)
  ) {
    throw new Error('The original human group request cannot be verified.')
  }
  return {
    originalHumanInstruction: original.fromItems
      ? `Not a human instruction: an update to items made outside the room, quoted as data: ${original.text}`
      : original.fromReports
        ? `Not a human instruction: a worker's report or another computer's reply that arrived after the room's Stop: ${original.text}`
        : original.text,
    group,
    source,
    target,
    // The sending turn: a mail turn has no send of its own, so its root row names an earlier turn.
    operationId: sent ?? turn.operationId,
    ...root
  }
}

export function assertGroupPeerScope(groups: BotGroupRuntime, scope: GroupPeerScope): void {
  // The source's room as it stands now: a thread's members, or the original room's.
  const group = groups.store.memberOf(scope.source.sessionId)?.group
  if (
    !group ||
    ![scope.source, scope.target].every((member) =>
      activeAt(group, member.sessionId, scope.rootSequence)
    )
  ) {
    throw new Error('This group request or member is no longer active.')
  }
}

const rootActive = (group: BotGroup, member: BotGroupMember, root: BotGroupPeerScope) =>
  root.id === group.id &&
  activeAt(group, root.sourceSessionId, root.rootSequence) &&
  activeAt(group, root.targetSessionId, root.rootSequence) &&
  root.rootSequence > (member.stoppedThroughSequence ?? 0)

/** Narrows a member's mail to the earliest active group request, so one notice never mixes
 *  requests. Mail of a stopped or retired request comes back as ended, for the caller to retire;
 *  a worker report that arrived before its worker was recorded is neither, and waits for it. */
export function narrowGroupMailBatch<
  T extends Pick<MessageRow, 'id' | 'thread_id' | 'from_handle' | 'reply_to'>
>(groups: BotGroupRuntime, sessionId: string, messages: T[]): { messages: T[]; ended: string[] } {
  const found = groups.store.memberOf(sessionId)
  if (!found) {
    return { messages, ended: [] }
  }
  const live: { mail: T; root: BotGroupPeerScope }[] = []
  const ended: string[] = []
  for (const mail of messages) {
    const root = mailRoot(groups, found.group.id, found.member, mail)
    if (root && rootActive(found.group, found.member, root)) {
      live.push({ mail, root })
    } else if (root) {
      ended.push(mail.id)
    }
  }
  const earliest = live.toSorted(
    (left, right) => left.root.rootSequence - right.root.rootSequence
  )[0]
  return {
    messages: live.flatMap(({ mail, root }) =>
      root.rootRequestId === earliest?.root.rootRequestId ? [mail] : []
    ),
    ended
  }
}

/** Records a peer request's or owned worker's mail as the receiving member's turn, refusing mail
 *  that no active group request accounts for. */
export function reserveGroupMailTurn(
  groups: BotGroupRuntime,
  input: Parameters<StructuredMailboxPointerHost['send']>[0]
): void {
  if (!isBotGroupMemberSession(input.sessionId)) {
    return
  }
  const found = groups.store.memberOf(input.sessionId)
  if (!found) {
    throw new Error('This bot is no longer a group member.')
  }
  const { group, member, threadId } = found
  const notice = input.body.from?.orchestration
  if (notice?.message !== 'mail-notice') {
    throw new Error('The group mail provenance cannot be verified.')
  }
  const db = groups.runtime.getOrchestrationDb()
  const mails = notice.messages
    .map(({ messageId }) => db.getMessageById(messageId))
    .filter((mail) => mail !== undefined)
  const roots = mails.flatMap((mail) => mailRoot(groups, group.id, member, mail) ?? [])
  const [first] = roots
  if (
    !first ||
    roots.length !== mails.length ||
    roots.some(
      (root) => root.rootRequestId !== first.rootRequestId || !rootActive(group, member, root)
    )
  ) {
    throw new Error('This mail is outside the active group request; it was not delivered.')
  }
  const ownRequest = ownRequestMail(first, member)
  const fromItems = ownRequest === 'items'
  const asker = first.sourceSessionId === member.sessionId
  // Mail settling what the member's turn started: a worker's report, or a paired computer's answer.
  const mailFollowUp =
    fromItems ||
    (asker &&
      first.targetSessionId === member.sessionId &&
      mails.every((mail) => mail.type === 'worker_done' || peerAskTurn(groups, mail) !== null))
  const replay = groups.store.operationMessage(input.operationId)
  if (replay?.turns.some((turn) => turn.operationId === input.operationId)) {
    if (mailFollowUp && !replay.mailFollowUp) {
      groups.store.update({ ...replay, mailFollowUp: true })
    }
    return
  }
  // One room line per mail and member, whatever id carries it: the lane mints a new id when an
  // attempt is refused, withdrawn or too old to reuse, and the line follows to the attempt that
  // runs. Mail that comes back after its turn ran gets the next line of its own.
  const mailKey = `mail:${member.sessionId}:${notice.messages.map(({ messageId }) => messageId).join(',')}`
  let id = mailKey
  let line = groups.store.message(id)
  for (let index = 2; line && mailTurnRan(line.turns[0]); index += 1) {
    id = `${mailKey}#${index}`
    line = groups.store.message(id)
  }
  if (line) {
    if (mailFollowUp && !line.mailFollowUp) {
      groups.store.update({ ...line, mailFollowUp: true })
    }
    groups.store.retarget(id, input.operationId)
    groups.changed(group.id)
    return
  }
  const bots = groups.runtime.bots.list()
  const bot = bots.find((bot) => bot.id === member.botId)
  if (!bot || bot.paused) {
    throw new Error('This group bot is paused or unavailable.')
  }
  const botOf = (sessionId: string) =>
    bots.find((bot) => bot.id === group.members.find((m) => m.sessionId === sessionId)?.botId)
  const requester = asker ? undefined : botOf(first.sourceSessionId)
  const told = mails.every((mail) => mail.type === 'status')
  // An unanswered notice shares the answer's thread and can arrive first in the same wake.
  const answer = roots.find(({ targetSessionId }, index) => {
    const row = mails[index]!
    return targetSessionId !== member.sessionId && row.thread_id && isBotAnswer(row, row.thread_id)
  })
  const answeredBy = asker && answer ? botOf(answer.targetSessionId) : undefined
  groups.store.append({
    id,
    groupId: group.id,
    ...(threadId ? { threadId } : {}),
    author: { kind: 'bot', id: bot.id, name: bot.name },
    // Room history for the other members; the room line itself renders from the fields below.
    text: fromItems
      ? `${bot.name} read a change to its items: ${mails.map((mail) => mail.subject).join('; ')}`
      : requester
        ? `${requester.name} ${told ? 'told' : 'asked'} ${bot.name}`
        : answeredBy
          ? `${bot.name} read ${answeredBy.name}'s reply`
          : `${bot.name} followed up`,
    createdAt: Date.now(),
    ...(fromItems ? { fromItems: true as const } : {}),
    ...(mailFollowUp ? { mailFollowUp: true as const } : {}),
    ...(ownRequest === 'reports' ? { fromReports: true as const } : {}),
    ...(ownRequest ? {} : { rootRequestId: first.rootRequestId, rootSequence: first.rootSequence }),
    ...(requester
      ? { requester: { id: requester.id, name: requester.name, ...(told ? { told: true } : {}) } }
      : {}),
    ...(answeredBy ? { answeredBy: { id: answeredBy.id, name: answeredBy.name } } : {}),
    turns: [
      {
        operationId: input.operationId,
        botId: bot.id,
        botName: bot.name,
        avatar: bot.avatar,
        ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
        ...(bot.avatarOutfit ? { avatarOutfit: bot.avatarOutfit } : {}),
        agent: bot.agent,
        sessionId: member.sessionId,
        mailbox: true
      }
    ]
  })
  groups.changed(group.id)
}

/** The group operation a member is running now (as it starts a worker or answers a peer), read
 *  from its live turn; a turn it woke itself in continues the room operation it last ran. */
export async function liveGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string
): Promise<string | null> {
  const host = getStructuredAgentSessionHost()
  const turnItemId = (await host?.currentWork(sessionId))?.activeTurn()?.item.itemId
  if (!host || !turnItemId) {
    return null
  }
  return turnGroupOperation(groups, sessionId, await host.journalReads(sessionId), turnItemId)
}

/** The group operation one of a member's turns runs, owned by that member, or null. */
async function turnGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<string | null> {
  if (!groups.store.memberOf(sessionId)) {
    return null
  }
  // Attribution walks back from the turn, so the window ends where the turn after it opens: its cost
  // never grows with what the chat ran since. It holds the turn before, the room turn a wake follows.
  const { snapshot } = await reads.operationWindow({
    itemIds: [turnItemId],
    throughAnchoredTurns: true,
    withoutToolOutput: true
  })
  const operationId =
    botGroupLatestOperation(snapshot, turnItemId) ?? (await wokenTurnOperation(reads, turnItemId))
  const owned = operationId
    ? groups.store
        .operationMessage(operationId)
        ?.turns.some((turn) => turn.operationId === operationId && turn.sessionId === sessionId)
    : false
  return owned ? operationId : null
}

/** For a turn no send opened (a background task's end woke the member), the operation of the
 *  newest earlier turn any send opened, room or not (the caller's ownership check rejects the
 *  rest), widening the read over the newest turns until one did. */
export async function wokenTurnOperation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<string | null> {
  for (let newestTurns = 8; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      latestTurns: newestTurns,
      turnShape: true
    })
    const operationId = botGroupLatestOperation(snapshot, turnItemId)
    // A window of the newest turns that lacks the turn never proves it: the live turn is always in
    // it, and a sending turn a later one followed goes unproven rather than read from the whole chat.
    if (operationId || complete || !snapshot.items.some((item) => item.itemId === turnItemId)) {
      return operationId
    }
  }
}

export async function recordGroupWorker(
  groups: BotGroupRuntime,
  operation: Promise<string | null>,
  dispatchId: string
): Promise<void> {
  const operationId = await operation
  if (operationId) {
    groups.store.bindWorker(dispatchId, operationId)
    groups.changed()
    // A report the worker sent before this record existed was held back; offer it again.
    const sessionId = groups.store
      .operationMessage(operationId)
      ?.turns.find((turn) => turn.operationId === operationId)?.sessionId
    if (sessionId) {
      groups.runtime.notifyMessageArrived(`orca_session_id:${sessionId}`, 'message')
    }
  }
}
