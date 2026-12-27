import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { ClientWorkspaceView } from '../../../../shared/rpc-contract/client-ui/client-workspace-view-params'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
import { workspaceIdentityFor } from '../../window-ownership/workspace-identity-resolution'

type ClientView = {
  workspaceKeys: Set<string>
  tabIds: Set<string>
  presentUntil: number
  /** Local desktop window key; absent for remote paired desktops. */
  ownerWindowKey?: string
}

/** Suppress host unread for reported desktop views and open phone sessions; workspace identity normalizes checkout path spellings. */
export class WorkspaceViewers {
  private readonly clients = new Map<string, ClientView>()
  private readonly phoneSessions = new Map<string, number>()
  private readonly selfRaisingClients = new Set<string>()
  private readonly pendingViews = new Set<Set<string>>()

  constructor(
    private readonly now: () => number,
    private readonly resolveIdentity: (
      worktreeId: string,
      hostId?: ExecutionHostId | null
    ) => WorkspaceIdentity = (worktreeId, hostId) => workspaceIdentityFor(worktreeId, hostId),
    /** The window drawing the workspace, or with a tab, that tab (a split workspace's may differ). */
    private readonly ownerOf: (ws: WorkspaceIdentity, tabId: string | null) => string = () =>
      MAIN_WINDOW_KEY
  ) {}

  /** Keep views that close before a delayed notification can identify its workspace. */
  trackViews() {
    const seen = new Set(this.phoneSessions.keys())
    for (const view of this.clients.values()) {
      this.recordViews(view.workspaceKeys, seen)
    }
    this.pendingViews.add(seen)
    return {
      seen: (id: string) => seen.has(worktreeIdentityKey(id)),
      dispose: () => this.pendingViews.delete(seen)
    }
  }

  private recordViews(keys: Set<string>, seen: Set<string>): void {
    for (const key of keys) {
      if (this.isViewing(key, null)) {
        seen.add(key)
      }
    }
  }

  /** Replaces the client's view; true the first time, so the caller ties it to the connection. */
  reportClientView(clientKey: string, view: ClientWorkspaceView, ownerWindowKey?: string): boolean {
    const known = this.clients.has(clientKey)
    const workspaceKeys = new Set(view.workspaceIds.map(worktreeIdentityKey))
    this.clients.set(clientKey, {
      workspaceKeys,
      tabIds: new Set(view.tabIds),
      presentUntil:
        view.presentForMs === null ? Number.POSITIVE_INFINITY : this.now() + view.presentForMs,
      ...(ownerWindowKey !== undefined ? { ownerWindowKey } : {})
    })
    for (const seen of this.pendingViews) {
      this.recordViews(workspaceKeys, seen)
    }
    return !known
  }

  /** Older desktops raise unread themselves; defer host raising until their connection drops via dropClient. */
  noteSelfRaisingClient(clientKey: string): void {
    this.selfRaisingClients.add(clientKey)
  }

  dropClient(clientKey: string): void {
    this.clients.delete(clientKey)
    this.selfRaisingClients.delete(clientKey)
  }

  /** A phone's open session on the workspace, until the returned release. */
  openPhoneSession(worktreeId: string): () => void {
    const key = worktreeIdentityKey(worktreeId)
    this.phoneSessions.set(key, (this.phoneSessions.get(key) ?? 0) + 1)
    for (const seen of this.pendingViews) {
      seen.add(key)
    }
    let open = true
    return () => {
      if (!open) {
        return
      }
      open = false
      const remaining = (this.phoneSessions.get(key) ?? 1) - 1
      if (remaining > 0) {
        this.phoneSessions.set(key, remaining)
      } else {
        this.phoneSessions.delete(key)
      }
    }
  }

  /** As the window's own rule: a pane is seen when its tab is on screen, else the workspace. */
  isViewing(worktreeId: string, paneKey: string | null, hostId?: ExecutionHostId | null): boolean {
    const key = worktreeIdentityKey(worktreeId)
    if (this.selfRaisingClients.size > 0 || this.phoneSessions.has(key)) {
      return true
    }
    const tabId = paneKey === null ? null : (parsePaneKey(paneKey)?.tabId ?? null)
    const now = this.now()
    let resolvedOwnerKey: string | undefined
    for (const view of this.clients.values()) {
      if (now >= view.presentUntil) {
        continue
      }
      if (view.ownerWindowKey !== undefined) {
        resolvedOwnerKey ??= this.ownerOf(this.resolveIdentity(worktreeId, hostId), tabId)
        if (view.ownerWindowKey !== resolvedOwnerKey) {
          continue
        }
      }
      if (tabId === null ? view.workspaceKeys.has(key) : view.tabIds.has(tabId)) {
        return true
      }
    }
    return false
  }
}
