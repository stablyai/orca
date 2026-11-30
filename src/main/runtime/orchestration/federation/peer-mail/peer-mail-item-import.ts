import { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  PeerMailItem,
  PeerMailRelayPayload
} from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { getRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { deletedCoordinatorChat } from '../../../rpc/methods/orchestration/messaging/deleted-coordinator-chat'
import { storePeerReply } from './peer-reply-store'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'

export const PulledPeerMail = lazyZodSchema(() => z.object({ items: z.array(PeerMailItem) }))

/** A Run this Orca coordinates there owns its conversation's items; any other is a peer-mail reply. */
export async function importPeerMailItem(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  environmentId: string,
  item: z.infer<typeof PeerMailItem>,
  signal: AbortSignal
): Promise<{ to: string; type: MessageRow['type'] } | undefined> {
  throwIfSignalAborted(signal)
  if (getRemoteRunLink(db, item.conversationId)) {
    const server = await waitForPromiseWithSignal(
      runtime.resolveOrchestrationWorkerServer(environmentId),
      signal
    )
    throwIfSignalAborted(signal)
    return importRemoteOwnedItem(db, remoteServerPin(server), item, {
      name: server.name,
      notify: (handle, type) => runtime.notifyMessageArrived(handle, type),
      deletedChat: deletedCoordinatorChat
    })
  }
  const conversation = db.getPeerMailConversation(item.conversationId)
  const payload = PeerMailRelayPayload.safeParse(safeJson(item.payload))
  if (
    conversation?.role !== 'home' ||
    conversation.environment_id !== environmentId ||
    !payload.success
  ) {
    // Nothing here can read it; acknowledging keeps the server's queue moving.
    console.warn(`[orchestration] Dropped unreadable reply ${item.messageId} from ${environmentId}`)
    return undefined
  }
  const stored = storePeerReply(runtime, db, conversation, item.messageId, payload.data)
  return stored ? { to: stored.to_handle, type: stored.type } : undefined
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
