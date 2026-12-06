import { FENCED_MAILBOX_CHECK_METHOD } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import { FencedMailboxCheckParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import {
  acknowledgeFencedDispatchMail,
  offerFencedDispatchMail
} from '../../../../orchestration/db/messages/fenced-dispatch-delivery'
import { currentFencedDispatchRecipient } from '../../../../orchestration/db/messages/fenced-dispatch-mail'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'

function deny(): never {
  throw new OrchestrationError('consumer_fenced', 'No verified local Dispatch recipient.')
}

export const FENCED_MAILBOX_CHECK = defineOrchestrationMethod({
  name: FENCED_MAILBOX_CHECK_METHOD,
  permission: 'workspace',
  params: FencedMailboxCheckParams,
  access: { kind: 'localOnly', targets: { ack: 'message' } },
  handler: ({ ack }, ctx) => {
    if (
      ctx.caller?.kind !== 'local-cli' ||
      ctx.callerScope?.kind !== 'owner' ||
      ctx.plugin ||
      ctx.pairedDeviceId
    ) {
      deny()
    }
    const { runtime, orchestrationCompatibilityEvidence: evidence } = ctx
    const readLiveProcess = () => {
      const proof = runtime.verifyOrchestrationCompatibilityCaller(evidence)
      if (proof?.hostScope.kind !== 'local' || proof.hostScope.hostId !== 'local') {
        return undefined
      }
      return {
        handle: proof.terminalHandle,
        paneKey: proof.paneKey,
        processIncarnation: proof.processIncarnation,
        launchTokenHash: proof.launchTokenHash
      }
    }

    const process = readLiveProcess()
    if (!process) {
      deny()
    }
    const db = runtime.getOrchestrationDb()
    const dispatch = db.getActiveDispatchForIdentity(process.handle, process.paneKey)
    const recipient =
      dispatch &&
      currentFencedDispatchRecipient(
        db,
        { runId: dispatch.run_id, dispatchId: dispatch.id },
        process
      )
    if (!recipient) {
      deny()
    }
    return ack
      ? { acknowledged: acknowledgeFencedDispatchMail(db, recipient, ack, readLiveProcess) }
      : { messages: offerFencedDispatchMail(db, recipient, readLiveProcess) }
  }
})
