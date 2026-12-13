import type { z } from 'zod'
import type { PeerMailItem } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { deletedCoordinatorChat } from '../../../rpc/methods/orchestration/messaging/deleted-coordinator-chat'
import { notifySettledRemoteWorker } from '../../charts/pipeline-stage-controller'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { getRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { storePulledPeerReply } from './peer-reply-store'

export type PulledPeerMailItem = {
  conversationId: string
  sequence: number
  messageId: string
  kind?: string
  payload: string
}

export async function importPulledPeerMailItem(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  environmentId: string,
  item: z.infer<typeof PeerMailItem> | PulledPeerMailItem,
  replyOptions?: { verifiedHostId?: string; stripBotIdentity?: boolean }
): Promise<{ to: string; type: MessageRow['type'] } | undefined> {
  if (getRemoteRunLink(db, item.conversationId)) {
    const server = await runtime.resolveOrchestrationWorkerServer(environmentId)
    return importRemoteOwnedItem(db, remoteServerPin(server), item, {
      name: server.name,
      notify: (handle, type) => runtime.notifyMessageArrived(handle, type),
      deletedChat: deletedCoordinatorChat,
      onAttemptSettled: (settlement) => notifySettledRemoteWorker(runtime, db, settlement)
    })
  }
  const stored = storePulledPeerReply(runtime, db, environmentId, item, replyOptions)
  return stored ? { to: stored.to_handle, type: stored.type } : undefined
}
