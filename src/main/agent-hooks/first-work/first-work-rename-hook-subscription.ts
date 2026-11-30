import type {
  FirstWorkBranchRenameDeps,
  maybeAutoRenameBranchOnFirstWork
} from './first-work-branch-rename'
import { agentHookServer } from '../server/agent-hook-server'

type RenameHandler = typeof maybeAutoRenameBranchOnFirstWork

let cachedRenameHandler: RenameHandler | null = null
let pendingRenameImport: Promise<RenameHandler> | null = null

export function installFirstWorkRenameHookSubscription(
  deps: FirstWorkBranchRenameDeps
): () => void {
  return agentHookServer.subscribeEnrichedStatus((event) => {
    // Identity refreshes/restored history are not new turns; structured sessions use their own rename seam.
    if (event.providerSessionOnly || event.restoredUnconfirmed || event.structuredHost) {
      return
    }
    const renameEvent = {
      paneKey: event.paneKey,
      tabId: event.tabId,
      worktreeId: event.worktreeId,
      state: event.payload.state,
      prompt: event.payload.prompt,
      assistantMessage: event.payload.lastAssistantMessage,
      isReplay: event.isReplay
    }
    if (cachedRenameHandler) {
      void cachedRenameHandler(renameEvent, deps)
      return
    }
    pendingRenameImport ??= import('./first-work-branch-rename').then(
      ({ maybeAutoRenameBranchOnFirstWork }) => {
        cachedRenameHandler = maybeAutoRenameBranchOnFirstWork
        return maybeAutoRenameBranchOnFirstWork
      }
    )
    void pendingRenameImport
      .then((handler) => handler(renameEvent, deps))
      .catch((error: unknown) => {
        pendingRenameImport = null
        console.warn('[first-work-rename] failed to load branch rename handler:', error)
      })
  })
}
