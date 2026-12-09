import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { pullRemoteTurnAfterMail } from '../../../rpc/methods/orchestration/worker/move/remote-turn-pull'
import { afterWorkerItemImported } from '../../worker-accounts/worker-account-limit-switch'
import { runTransferHomeRequest } from '../../transfer/worker-transfer-home-request'
import { relayTeammateMail } from '../remote-owned/teammate-mail-relay'
import { getRemoteRunLink } from '../../db/remote-owned/remote-run-links'

/** After a pulled Run item: fetch a moved worker's turn, settle the account of a worker it reports on, run a transfer it asks for, deliver its mail to a teammate. */
export function afterRemoteItemImported(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  item: Parameters<typeof afterWorkerItemImported>[2] & { kind?: string },
  imported: boolean
): void {
  pullRemoteTurnAfterMail(runtime, item.conversationId, item.payload)
  if (imported) {
    afterWorkerItemImported(runtime, db, item)
    void runTransferHomeRequest(runtime, db, item)
    const link = getRemoteRunLink(db, item.conversationId)
    if (link) {
      relayTeammateMail(runtime, db, link.environment_id)
    }
  }
}
