import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { ItemGoneEvent } from '../../shared/window-ownership/window-claim-mutations'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'

type OwnershipItemGoneListener = (event: ItemGoneEvent) => void

const listeners = new Set<OwnershipItemGoneListener>()

export function onOwnershipItemGone(listener: OwnershipItemGoneListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyOwnershipItemGone(event: ItemGoneEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (error) {
      console.warn('[window-ownership] itemGone listener failed:', error)
    }
  }
}

export function notifyWorkspaceOwnershipGone(
  hostId: ExecutionHostId,
  workspaceKey: string,
  instanceId?: string
): void {
  notifyOwnershipItemGone({
    kind: 'workspace',
    hostId,
    workspaceKey,
    ...(instanceId !== undefined ? { instanceId } : {})
  })
}

export function notifyBotOwnershipGone(hostId: ExecutionHostId, homeWorkspaceKey: string): void {
  notifyOwnershipItemGone({ kind: 'bot', hostId, homeWorkspaceKey })
}

export function notifyLocalBotOwnershipGone(folderWorkspaceId: string): void {
  notifyBotOwnershipGone(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(folderWorkspaceId))
}
