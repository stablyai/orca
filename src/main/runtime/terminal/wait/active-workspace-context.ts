import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import {
  activeSessionWorkspaceId,
  activeWorkspaceSelectorScopes,
  resolveRemoteWorkspaceContext,
  type ActiveWorkspaceContext,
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

  /** The workspace the stored session focuses; null on the start screen, never another tab's. */
  async resolve(): Promise<ActiveWorkspaceContext | null> {
    const session = this.host.getStore()?.getWorkspaceSession()
    const hostId = session?.activeWorkspaceExecutionHostId ?? undefined
    const worktreeId = activeSessionWorkspaceId(session)
    if (!worktreeId) {
      return null
    }
    for (const scope of activeWorkspaceSelectorScopes(hostId)) {
      try {
        const resolved = await this.host.resolveWorkspaceSelector(`id:${worktreeId}`, scope)
        // A stale stamp can resolve on another host, so the row's own host wins.
        const executionHostId = resolved.hostId ?? hostId
        return {
          worktreeId: resolved.id,
          ...(resolved.identity ? { identityKey: resolved.identity.key } : {}),
          path: resolved.git.path,
          branch: resolved.git.branch,
          displayName: resolved.displayName,
          ...(executionHostId ? { executionHostId } : {})
        }
      } catch {
        // A remote worktree is not in the local catalog; project what the stored row knows.
      }
    }
    const stored = await resolveRemoteWorkspaceContext(
      this.host.getStore(),
      this.pairedContexts,
      worktreeId,
      hostId
    )
    return stored && hostId ? { ...stored, executionHostId: hostId } : stored
  }
}
