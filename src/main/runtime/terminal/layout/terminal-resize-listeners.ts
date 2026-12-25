import '../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-lifecycle'
import { OrcaRuntimeWithApplyMobileDisplayMode } from './terminal-display-mode'
import { addListenerToMap } from './terminal-listener-map'
import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'

import { WorktreeSpawnPendingError } from '../../workspaces/lifecycle/worktree-terminal-mutation-lock'
import { DEFAULT_TERMINAL_LIST_LIMIT } from '../query/terminal-list-limit'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'

const LIST_SPAWN_WAIT_MS = 2000

export abstract class OrcaRuntimeWithSubscribeToTerminalResize extends OrcaRuntimeWithApplyMobileDisplayMode {
  subscribeToTerminalResize(
    ptyId: string,
    listener: (event: {
      cols: number
      rows: number
      displayMode: string
      reason: string
      seq?: number
    }) => void
  ): () => void {
    return addListenerToMap(this.resizeListeners, ptyId, listener)
  }

  protected notifyTerminalResize(
    ptyId: string,
    event: { cols: number; rows: number; displayMode: string; reason: string; seq?: number }
  ): void {
    const listeners = this.resizeListeners.get(ptyId)
    if (!listeners) {
      return
    }
    notifyRuntimeListeners(listeners, (listener) => listener(event), 'pty-resize')
  }

  async listTerminals(
    worktreeSelector?: string,
    limit = DEFAULT_TERMINAL_LIST_LIMIT,
    opts: {
      handles?: readonly string[]
      waitForSpawns?: boolean
      requireFreshPtyLiveness?: boolean
      includeVisualLayouts?: boolean
      takes?: (filedIn: string) => boolean
      alternateScreenGridPreviews?: boolean
    } = {}
  ): Promise<RuntimeTerminalListResult> {
    if (!opts.waitForSpawns) {
      return this.terminalList.list(worktreeSelector, limit, opts)
    }
    const deadline = Date.now() + LIST_SPAWN_WAIT_MS
    for (;;) {
      try {
        return await this.terminalList.list(worktreeSelector, limit, opts)
      } catch (error) {
        if (
          !(error instanceof WorktreeSpawnPendingError) ||
          !(await this.terminalMutationLock.waitForSpawns(error.key, deadline)) ||
          Date.now() >= deadline
        ) {
          throw error
        }
      }
    }
  }

  protected getTerminalTopologyRevision(worktreeId: string): number {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    return (
      this.getWorkspaceSessionForWorktree(worktreeId)?.terminalTopologyRevisionByRepoId?.[repoId] ??
      this.terminalTopologyRevisionByRepoId.get(repoId) ??
      0
    )
  }

  async adoptTerminalOrphans(
    request: RuntimeTerminalOrphanAdoptionRequest
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    if (request.claims.length === 0) {
      throw new Error('terminal_orphan_claims_required')
    }
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(request.worktree)
    return this.runWorktreeTerminalMutation(workspace.id, async () => {
      const resolvedWorkspace = workspace.folderWorkspace
        ? this.folderWorkspaceToResolvedWorktree(workspace.folderWorkspace)
        : await this.resolveGitWorktreeSelector(`id:${workspace.id}`)
      const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
        [resolvedWorkspace],
        workspace.id,
        undefined,
        workspace.connectionId ?? null
      )
      if (!inventory) {
        throw new Error('terminal_liveness_unavailable')
      }
      return this.adoptTerminalOrphansFromInventoryUnderMutation(
        request,
        workspace,
        inventory,
        'client'
      )
    })
  }
}
