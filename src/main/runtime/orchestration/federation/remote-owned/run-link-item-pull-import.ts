// One pulled item of a Run this Orca coordinates on a paired server, imported behind the replay fence.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { PeerMailItem } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { deletedCoordinatorChat } from '../../../rpc/methods/orchestration/messaging/deleted-coordinator-chat'
import { FENCED, pullFenceMoved, type PullFence } from './remote-owned-replay-fence'

export async function importPulledRunLinkItem(
  runtime: Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer' | 'notifyMessageArrived'>,
  db: OrchestrationDb,
  item: ReturnType<typeof PeerMailItem.parse>,
  pull: PullFence
): Promise<ReturnType<typeof importRemoteOwnedItem> | typeof FENCED> {
  pull.runLinks.add(item.conversationId)
  const server = await runtime.resolveOrchestrationWorkerServer(pull.environmentId)
  // Checked in the same turn as the import, so a replay's rewind never lands between them.
  if (pullFenceMoved(pull)) {
    return FENCED
  }
  return importRemoteOwnedItem(db, remoteServerPin(server), item, {
    name: server.name,
    notify: (handle, type) => runtime.notifyMessageArrived(handle, type),
    deletedChat: deletedCoordinatorChat
  })
}
