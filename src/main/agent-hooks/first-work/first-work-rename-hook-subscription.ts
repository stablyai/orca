import { isLocalHookConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type * as FirstWorkBranchRename from './first-work-branch-rename'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename'
import { agentHookServer } from '../server/agent-hook-server'

export function installFirstWorkRenameHookSubscription(
  deps: FirstWorkBranchRenameDeps
): () => void {
  let loadedModule: Promise<typeof FirstWorkBranchRename> | null = null
  const getModule = (): Promise<typeof FirstWorkBranchRename> => {
    loadedModule ??= import('./first-work-branch-rename').catch((error: unknown) => {
      loadedModule = null
      throw error
    })
    return loadedModule
  }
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
      isRemoteHost: !isLocalHookConnectionId(event.connectionId),
      tabId: event.tabId,
      worktreeId: event.worktreeId,
      state: event.payload.state,
      prompt: event.payload.prompt,
      assistantMessage: event.payload.lastAssistantMessage,
      isReplay: event.isReplay
    }
    void getModule()
      .then(({ maybeAutoRenameBranchOnFirstWork }) =>
        maybeAutoRenameBranchOnFirstWork(renameEvent, deps)
      )
      .catch((error: unknown) => {
        console.warn('[first-work-rename] failed to load branch rename handler:', error)
      })
  })
}
