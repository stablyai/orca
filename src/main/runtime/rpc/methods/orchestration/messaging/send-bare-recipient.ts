import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrchestrationPartyIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveBareOrchestrationRecipient, type SendRecipientWarning } from './recipient-routing'
import { prepareSessionRecipient } from './session-recipient'
import { sendRecipientRefusal } from './legacy-attachment-recipient-refusal'

export async function resolveBareSendRecipient(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  to: string
  sender: OrchestrationPartyIdentity
  senderRunId: string | undefined
  messageRunId: string | undefined
  explicitRunId: string | undefined
  orchestrationCaller: OrchestrationEntryCaller | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  rawToParam: string | undefined
  sendWarnings: SendRecipientWarning[]
}): Promise<{ to: string; messageRunId: string | undefined }> {
  const recipient = resolveBareOrchestrationRecipient({
    runtime: args.runtime,
    db: args.db,
    handle: args.to,
    senderRunId: args.senderRunId,
    senderCoordinates: (runId) => args.db.getCoordinatedRun(args.sender, runId) !== undefined,
    explicitRunId: args.explicitRunId,
    terminalRecipient: await prepareSessionRecipient(
      args.runtime,
      args.to,
      args.revalidateLegacyCoordinator
    )
  })
  if (!recipient.ok) {
    throw sendRecipientRefusal(args.db, args.to, recipient)
  }
  // A paired Orca's former worker may since have taken up local work; it is no longer its to reach.
  if (
    args.orchestrationCaller?.kind === 'peer' &&
    recipient.runId !== args.orchestrationCaller.peerRun.run_id
  ) {
    throw new OrchestrationError(
      'forbidden',
      `${args.rawToParam} now works outside the Run ${args.orchestrationCaller.peerRun.home_label} coordinates here. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (recipient.warning) {
    args.sendWarnings.push(recipient.warning)
  }
  return {
    to: recipient.to,
    messageRunId: recipient.runId ?? args.messageRunId
  }
}
