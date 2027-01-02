// Progress changes the asking chat's card. It never enters a mailbox or an agent's input.
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { hasHandoffProgressCard } from '../../../../../bots/requests/bot-request-view'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../core'
import { botRequestRecord } from './bot-request-record'

export function recordHandoffProgress(
  original: MessageRow,
  progress: string,
  { runtime, orchestrationCaller, recordMutationReceipt }: RpcContext
): { handoffId: string; next: string } {
  const caller = sessionCallerOf(orchestrationCaller)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const request = botRequestRecord(db, original.id)
  if (
    !caller ||
    original.to_handle !== caller.address ||
    !request ||
    !hasHandoffProgressCard(request, original.from_handle) ||
    botOfSession(runtime.parts.bots.records, caller.sessionId)?.id !== request.toBotId
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Use --progress in the chat that received a handoff with a card from another bot on this computer.',
      { effectsApplied: false }
    )
  }
  const receipt = {
    handoffId: original.id,
    next: 'Progress is on the handoff card. Reply without --progress for a result or blocker.'
  }
  const updated = db.botRequests.setHandoffProgress(original.id, progress, () =>
    recordMutationReceipt?.(receipt)
  )
  if (!updated) {
    throw new OrchestrationError('invalid_argument', 'This handoff is no longer open.', {
      effectsApplied: false
    })
  }
  runtime.parts.bots.notifyBotsChanged({ botIds: [request.toBotId], kinds: ['requests'] })
  return receipt
}
