import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import {
  activeSessionFocus,
  activeWorkspaceSelectorScopes,
  resolveRemoteWorkspaceContext,
  type ActiveWorkspaceContext,
  type ActiveWorkspaceFocus,
  type PairedWorkspaceContextSource
} from './active-worktree-context-fallback'

export type ActiveWorkspaceContextResolverHost = {
  getStore(): RuntimeStore | null
  resolveWorkspaceSelector(
    selector: string,
    scope: ReturnType<typeof activeWorkspaceSelectorScopes>[number]
  ): Promise<ResolvedWorktree>
}

export class ActiveWorkspaceContextResolver {
  private pairedContexts: PairedWorkspaceContextSource | null = null

  constructor(private readonly host: ActiveWorkspaceContextResolverHost) {}

  /** Paired servers' workspace rows the desktop holds; set while relay hosts are attached. */
  setPairedSource(source: PairedWorkspaceContextSource | null): void {
    this.pairedContexts = source
  }

  /**
   * The workspace the stored session focuses; null on the start screen, never another tab's.
   * `workspace` names one instead (a secondary window's own), null when that window shows none.
   */
  async resolve(workspace?: ActiveWorkspaceFocus | null): Promise<ActiveWorkspaceContext | null> {
    const focus =
      workspace === undefined
        ? activeSessionFocus(this.host.getStore()?.getWorkspaceSession())
        : workspace
    if (!focus) {
      return null
    }
    const { hostId, workspaceKey: worktreeId } = focus
    for (const scope of activeWorkspaceSelectorScopes(hostId)) {
      try {
        const resolved = await this.host.resolveWorkspaceSelector(`id:${worktreeId}`, scope)
        return {
          worktreeId: resolved.id,
          ...(resolved.identity ? { identityKey: resolved.identity.key } : {}),
          path: resolved.git.path,
          branch: resolved.git.branch,
          displayName: resolved.displayName
        }
      } catch {
        // A remote worktree is not in the local catalog; project what the stored row knows.
      }
    }
    return resolveRemoteWorkspaceContext(
      this.host.getStore(),
      this.pairedContexts,
      worktreeId,
      hostId
    )
  }
}
