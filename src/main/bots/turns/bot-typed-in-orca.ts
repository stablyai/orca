// Whether a message in a bot's chat is one a person typed in Orca, read from Orca's own record of the
// send: never Orca's own message (a continue after a restart or a usage limit), an agent's, an
// automation's or a connector delivery's.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentJournalTurnOpener,
  type AgentJournalTurnOpenerRows
} from '#shared/agent-session/journal/agent-session-journal-turn-opener'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import type { Bot } from '../../../shared/bot-types'
import type { BotRequestPerson } from '../../../shared/bots/access/bot-acts-for'
import { isAnotherAgentsMail } from '#shared/bots/turns/bot-memory-source'
import { botHomeOpenable, botShareAskerOf } from '../../../shared/bots/chats/bot-home-of'

/** Whether a person sent a journal item, by Orca's record of the send. Made for one read of a chat's
 *  journal and dropped with it, so it never answers from submissions another read holds. */
export type PersonSends = (itemId: string) => boolean

/** Orca's sends by the journal item each became, indexed on the first lookup: one pass over the
 *  submissions however many messages a turn took. */
export function personSendsOf(submissions: readonly AgentJournalSubmission[]): PersonSends {
  let byItem: Map<string, AgentJournalSubmission> | undefined
  return (itemId) => {
    byItem ??= sendsByItem(submissions)
    const sent = byItem.get(itemId)
    return sent !== undefined && isPersonSend(sent)
  }
}

// The earliest submission naming each item by its client key or its provider id, in one pass in
// submission order: a provider id an earlier send adopted wins over a later send's client key, as a
// search in order finds it. An empty provider id is still an id.
function sendsByItem(
  submissions: readonly AgentJournalSubmission[]
): Map<string, AgentJournalSubmission> {
  const byItem = new Map<string, AgentJournalSubmission>()
  for (const submission of submissions) {
    const key = agentJournalSubmissionKey(submission.clientMessageId)
    if (!byItem.has(key)) {
      byItem.set(key, submission)
    }
    const provider = submission.providerItemId
    if (typeof provider === 'string' && !byItem.has(provider)) {
      byItem.set(provider, submission)
    }
  }
  return byItem
}

function isPersonSend(sent: AgentJournalSubmission): boolean {
  // As the journal reads a personal send; Orca's continues name no sender and come from the host.
  // A queued card handed over says nothing of who queued it here, so it fails safe.
  return (
    sent.queuedMessageId === undefined &&
    (sent.source?.kind === 'user' || (sent.source === undefined && sent.origin === 'client'))
  )
}

/** Orca's own message, such as a continue after a restart, goes on for whoever wrote before it. */
export function isOrcasOwnMessage(body: AgentJournalItemBody): boolean {
  return (
    body.kind === 'message' &&
    // A connector's message without an asker is from a person Orca can't name.
    body.origin !== 'connector' &&
    !(body.typedBy ?? body.asker ?? body.from ?? body.automationRun ?? body.memorySource)
  )
}

/** A person typed it in Orca: an automation's run or event, agent mail and deliveries are marked. */
export function typedInOrcaByPerson(item: AgentJournalRenderItem, sends: PersonSends): boolean {
  const body = item.body
  return (
    body.kind === 'message' &&
    !body.from &&
    body.origin === undefined &&
    !body.asker &&
    !body.memorySource &&
    !body.automationRun &&
    // Sent by an agent through Orca (its CLI stamps it): never a person, whatever its source says.
    body.typedBy?.by !== 'agent' &&
    sends(item.itemId)
  )
}

/** A person's own words by the host's stamp of where they typed them, which a queued message keeps.
 *  Orca's own prompts (a Look around, an agent's first message) and a room's posts carry no stamp. */
export function typedInOrcaAsStamped(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'message' &&
    (item.body.typedBy?.by === 'host' || item.body.typedBy?.by === 'device') &&
    typedInOrcaByPerson(item, () => true)
  )
}

/** Typed at the host's own window, by its stamp alone (`typedInOrcaAsStamped`). */
export function typedAtHostAsStamped(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'message' && item.body.typedBy?.by === 'host' && typedInOrcaAsStamped(item)
  )
}

/** The owner typed it in Orca, as the host itself saw: at its own window. A paired device's account is
 *  only what it declares, so even one matching the host's is not proof; it never makes a turn the
 *  owner's over whom its conversation acts for. No stamp, or any device, is not. */
export function typedInOrcaByOwner(item: AgentJournalRenderItem, sends: PersonSends): boolean {
  const typedBy = item.body.kind === 'message' ? item.body.typedBy : undefined
  return typedBy?.by === 'host' && typedInOrcaByPerson(item, sends)
}

/** Typed on a paired device the host did not find on its own account (another account, or one it
 *  couldn't compare), by a person or by an agent's CLI over its pairing. Such a message never acts
 *  for the owner, whomever its conversation acts for. */
export function typedOnAnotherDevice(item: Pick<AgentJournalRenderItem, 'body'>): boolean {
  const typedBy = item.body.kind === 'message' ? item.body.typedBy : undefined
  return (
    (typedBy?.by === 'device' || (typedBy?.by === 'agent' && typedBy.deviceId !== undefined)) &&
    typedBy.own !== true
  )
}

/** Who typed a message in a shared agent's chat, as the host stamped it: the owner (at the host's own
 *  window, or on a paired device of their own account), or a teammate the agent is shared with (their
 *  share device's account; on a bot with a team, one who lost it since too); null for anyone else and
 *  for messages from before stamps. The one reading of a message's typist for whom it asks as. */
export function botMessageTypist(
  bot: Pick<Bot, 'shares'> | null,
  typedBy: AgentJournalTypedBy | undefined
): 'owner' | BotRequestPerson | null {
  // A share device never reads as the owner's own (`pairedDeviceTypist`).
  if (typedBy?.by === 'host' || (typedBy?.by === 'device' && typedBy.own === true)) {
    return 'owner'
  }
  const accountId = typedBy?.by === 'device' && typedBy.own !== true ? typedBy.accountId : undefined
  const theirs = typedBy?.by === 'device' && typedBy.share === true
  return bot && accountId && (theirs || botHomeOpenable(bot, { accountId }))
    ? botShareAskerOf(bot, accountId)
    : null
}

/** Whether the turn took both the owner's message and another agent's mail: as its opener, or placed
 *  in it by the host. Only the host's stamp makes a message the owner's, so one typed with
 *  `orca agent send`, a teammate's and one that just waited behind the turn never count. */
export function ownerAndAgentTurn(journal: AgentJournalTurnOpenerRows, turnId: string): boolean {
  const turn = journal.items.findLast(({ body }) => body.kind === 'turn' && body.turnId === turnId)
  const openerId = turn?.body.kind === 'turn' ? turn.body.userItemId : undefined
  const opener = openerId ? agentJournalTurnOpener(journal, openerId) : null
  const took = journal.items.filter(
    (item) =>
      item === opener ||
      (item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === turn?.itemId)
  )
  return (
    took.some(({ body }) => isAnotherAgentsMail(body)) &&
    took.some(
      ({ body }) =>
        body.kind === 'message' &&
        body.role === 'user' &&
        !body.from &&
        !body.origin &&
        !body.memorySource &&
        botMessageTypist(null, body.typedBy) === 'owner'
    )
  )
}
