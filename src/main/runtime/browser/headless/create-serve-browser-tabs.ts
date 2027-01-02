import type { RuntimeBrowserHostBindings } from '../installation/runtime-browser-host-bindings'
import type { RuntimeBrowserDeps } from '../runtime-browser-contract'
import { afterQueuedStoreWrites } from './serve-browser-layout-applies'
import { ServeBrowserTabs } from './serve-browser-tabs'

/** The browser tabs this host saves and opens itself while no window does. */
export function createServeBrowserTabs(
  { window, host, sessions }: RuntimeBrowserDeps,
  bindings: RuntimeBrowserHostBindings
): ServeBrowserTabs {
  return new ServeBrowserTabs({
    backend: () => (window.hasAuthoritativeWindow() ? null : bindings.offscreenBackend),
    windowless: () => !window.hasAuthoritativeWindow(),
    livePageIds: (worktreeId) =>
      new Set(
        (bindings.agentBridge?.tabList?.(worktreeId).tabs ?? []).map((tab) => tab.browserPageId)
      ),
    savedWorktreeIds: () =>
      (host.store?.getWorkspaceSessionHostIds() ?? []).flatMap((hostId) =>
        Object.keys(host.store?.getWorkspaceSession(hostId).browserTabsByWorktree ?? {})
      ),
    session: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    hostId: (worktreeId) => sessions.sessionHostIdOf(worktreeId),
    save: (worktreeId, session) => sessions.setWorkspaceSessionForWorktree(worktreeId, session),
    equalizeGroupSplits: () => host.store?.getSettings().terminalEqualizeSplits !== false,
    applyLayout: async (command, hostId) => {
      const store = host.requireStore()
      if (!store.applyLayoutCommand) {
        throw new Error('layout_store_unavailable')
      }
      return store.applyLayoutCommand(command, [hostId])
    },
    afterQueuedWrites: () => afterQueuedStoreWrites(host.store)
  })
}
