import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { turnsWorkIsFor } from '../../../../../bots/turns/bot-turn-for'
import { requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { parseBotAddress } from '#shared/bot-roster'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { readActingSender, type ActingSender } from './bot-recipient'
import { answersRequest, askedInConversation } from './bot-request-record'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { mayNameSession } from './session-recipient'

type PeerMailSending = {
  /** Whom the sending turn acts for, and whom it is for; empty for mail that can reach no bot. */
  sendingFor: { askers?: BotRequestAsker[]; isFor?: BotRequestAsker[] }
  /** Keeps the conversation a question or handoff was sent from, as a local bot request does, so
   *  its answer goes back there. Called before delivery: the answer can come first. Returns how to
   *  forget it when nothing was delivered. */
  recordAsk: (messageId: string, type: string, peerConversation: string) => () => void
  /** The sending chat shows the request and its answer on a card, as one to a bot here would. */
  onCard: boolean
}

const NOTHING_RECORDED: PeerMailSending['recordAsk'] = () => () => {}

/** Whom the sending turn acts for, as a local send records it, for mail another computer may hand
 *  to one of its bots, so it never reads the request as the owner's alone. A session address may be
 *  a bot's chat there, which only that computer can tell; other mail carries none. */
export async function peerMailSendingAskers(
  runtime: OrcaRuntimeService,
  orchestrationCaller: OrchestrationEntryCaller | undefined,
  caller: { address: string; paneKey: string | null },
  mail: { to: string; type?: string; chat?: string; item?: string }
): Promise<PeerMailSending> {
  const mayReachBot =
    parseBotAddress(mail.to) !== null ||
    mayNameSession(mail.to) ||
    mail.chat !== undefined ||
    mail.item !== undefined
  if (!mayReachBot) {
    return { sendingFor: {}, recordAsk: NOTHING_RECORDED, onCard: false }
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const acting = await callerActsIn(runtime, orchestrationCaller, caller)
  if (!acting) {
    return { sendingFor: {}, recordAsk: NOTHING_RECORDED, onCard: false }
  }
  const sendingFor = {
    askers: requestAskersOf(acting.turn),
    isFor: turnsWorkIsFor(acting.turn)
  }
  const asked = askedInConversation(runtime, acting)
  const onCard =
    (mail.type === 'question' || mail.type === 'handoff') &&
    parseBotAddress(mail.to) !== null &&
    parseOrcaSessionAddress(caller.address) !== null &&
    !acting.worker &&
    acting.sessionId !== null &&
    !isBotGroupMemberSession(acting.sessionId) &&
    asked.askedInConversation === undefined &&
    answersRequest(db, acting).answersRequest === undefined
  return {
    sendingFor,
    onCard,
    recordAsk: (messageId, type, peerConversation) => {
      // A retried send has the same id; the earlier try may have been delivered.
      if (
        !asked.askedInConversation ||
        (type !== 'question' && type !== 'handoff') ||
        db.botRequests.getBotRequest(messageId)
      ) {
        return () => {}
      }
      const record: BotRequestRecord = {
        fromBotId: acting.bot?.id ?? null,
        fromBotName: acting.bot?.name ?? null,
        // The bot is the other computer's, known here only by the address.
        toBotId: mail.to,
        toBotName: mail.to,
        purpose: type,
        depth: 1,
        ...sendingFor,
        request: acting.turn.request,
        conversation: acting.conversation,
        peerConversation,
        ...asked
      }
      db.botRequests.reserveBotRequest({
        messageId,
        rootKey: `send:${messageId}`,
        fromBotId: record.fromBotId,
        toBotId: record.toBotId,
        purpose: record.purpose,
        depth: record.depth,
        record: JSON.stringify(record)
      })
      return () => db.botRequests.releaseBotRequest(messageId)
    }
  }
}

/** The chat a caller acts in and its turn; a bot's worker acts in the chat that started it. */
export const callerActsIn = (
  runtime: OrcaRuntimeService,
  orchestrationCaller: OrchestrationEntryCaller | undefined,
  caller: { address: string; paneKey: string | null },
  claimedSession?: string
): Promise<ActingSender | null> =>
  readActingSender(
    runtime,
    runtime.parts.orchestration.getOrchestrationDb(),
    sessionCallerOf(orchestrationCaller)?.sessionId ?? claimedSession,
    {
      sender: orchestrationCallerIdentity(runtime, {
        handle: caller.address,
        paneKey: caller.paneKey,
        session: orchestrationCaller
      })
    },
    null
  )
