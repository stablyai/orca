import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { pullRemoteTurnAfterMail } from '../../../rpc/methods/orchestration/worker/move/remote-turn-pull'
import { afterWorkerItemImported } from '../../worker-accounts/worker-account-limit-switch'
import { runTransferHomeRequest } from '../../transfer/worker-transfer-home-request'
import { relayTeammateMail } from '../remote-owned/teammate-mail-relay'
import { getRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import {
  importRemoteOwnedItem,
  type PulledRemoteOwnedItem
} from '../../db/remote-owned/remote-owned-import'
import type { MessageRow } from '../../db/orchestration-records'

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

/** Imports a pulled item of a Run this Orca coordinates on that server, then runs its follow-ups. */
export async function importRemoteRunItem(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  environmentId: string,
  item: PulledRemoteOwnedItem & Parameters<typeof afterRemoteItemImported>[2]
): Promise<{ to: string; type: MessageRow['type'] } | undefined> {
  const [server, { deletedCoordinatorChat }] = await Promise.all([
    runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId),
    import('../../../rpc/methods/orchestration/messaging/deleted-coordinator-chat')
  ])
  const imported = importRemoteOwnedItem(db, remoteServerPin(server), item, {
    name: server.name,
    notify: (handle, type) => runtime.parts.mail.notifyMessageArrived(handle, type),
    deletedChat: deletedCoordinatorChat
  })
  afterRemoteItemImported(runtime, db, item, Boolean(imported))
  return imported && 'to' in imported ? imported : undefined
}
