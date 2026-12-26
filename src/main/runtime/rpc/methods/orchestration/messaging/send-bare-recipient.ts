import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationPartyIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveBareOrchestrationRecipient } from './recipient-routing'
import { prepareSessionRecipient } from './session-recipient'
import { sendRecipientRefusal } from './legacy-attachment-recipient-refusal'
import type { SendRecipientWarning } from './send-recipient-warning'

/** Resolves a bare terminal or session handle after bot routing, including the paired-peer Run fence. */
export async function resolveBareSendRecipient(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  to: string
  originalTo: string | undefined
  sender: OrchestrationPartyIdentity
  senderRunId: string | undefined
  explicitRunId: string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  orchestrationCaller: OrchestrationEntryCaller | undefined
  sendWarnings: SendRecipientWarning[]
}): Promise<{ to: string; runId: string | undefined }> {
  const recipient = resolveBareOrchestrationRecipient({
    runtime: args.runtime,
    db: args.db,
    handle: args.to,
    senderRunId: args.senderRunId,
    senderCoordinates: (runId) => args.db.runs.getCoordinatedRun(args.sender, runId) !== undefined,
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
      `${args.originalTo} now works outside the Run ${args.orchestrationCaller.peerRun.home_label} coordinates here. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (recipient.warning) {
    args.sendWarnings.push(recipient.warning)
  }
  return { to: recipient.to, runId: recipient.runId }
}
