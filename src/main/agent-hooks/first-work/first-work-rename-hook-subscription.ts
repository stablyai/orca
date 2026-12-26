import { isLocalHookConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { dispatchFirstWorkRename } from './first-work-branch-rename-event'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename'
import { agentHookServer } from '../server/agent-hook-server'

export function installFirstWorkRenameHookSubscription(
  deps: FirstWorkBranchRenameDeps
): () => void {
  return agentHookServer.subscribeEnrichedStatus((event) => {
    // Identity refreshes/restored history are not new turns; structured sessions use their own rename seam.
    if (
      event.providerSessionOnly ||
      event.restoredUnconfirmed ||
      event.structuredHost ||
      event.isReplay ||
      event.payload.state !== 'working'
    ) {
      return
    }
    const renameEvent = {
      paneKey: event.paneKey,
      receivedAt: event.receivedAt,
      isRemoteHost: !isLocalHookConnectionId(event.connectionId),
      tabId: event.tabId,
      worktreeId: event.worktreeId,
      state: event.payload.state,
      prompt: event.payload.prompt,
      assistantMessage: event.payload.lastAssistantMessage,
      isReplay: event.isReplay,
      agentType: event.payload.agentType
    }
    void dispatchFirstWorkRename(renameEvent, deps)
  })
}
