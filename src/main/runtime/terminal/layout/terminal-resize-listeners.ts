import '../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-lifecycle'
import { OrcaRuntimeWithApplyMobileDisplayMode } from './terminal-display-mode'
import { addListenerToMap } from './terminal-listener-map'
import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'

import { DEFAULT_TERMINAL_LIST_LIMIT } from '../query/terminal-list-limit'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { WorkerTerminalProcessExitProof } from '../../orchestration/terminal-authority/release/worker-terminal-process-exit-proof'
import { WorkerAgentLaunchers } from '../../orchestration/workers/launch/worker-agent-launchers'
import type { AgentLaunchScope } from '../../session-tabs/chat/structured-session-tab-restoration'
import { ActiveWorkspaceContextResolver } from '../wait/active-workspace-context'
import type { ActiveWorkspaceContext } from '../wait/active-worktree-context-fallback'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'

export abstract class OrcaRuntimeWithSubscribeToTerminalResize extends OrcaRuntimeWithApplyMobileDisplayMode {
  private readonly workerExitProof = new WorkerTerminalProcessExitProof({
    getOrchestrationDb: () => this.getOrchestrationDbIfAvailable(),
    getController: () => this.ptyController
  })

  private readonly workerAgentLaunchers = new WorkerAgentLaunchers({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    resolveRepoSelector: (selector) => this.resolveRepoSelector(selector),
    resolveLaunchScope: (selector) => this.resolveTerminalWorkspaceLaunchScope(selector),
    getLaunchPlatform: (scope) => this.getAgentLaunchPlatformForWorkspace(scope),
    getRuntimeId: () => this.getRuntimeId()
  })

  readonly activeWorkspaceContext = new ActiveWorkspaceContextResolver({
    getStore: () => this.store,
    resolveWorkspaceSelector: (selector, scope) => this.resolveWorkspaceSelector(selector, scope)
  })

  protected abstract getAgentLaunchPlatformForWorkspace(scope: AgentLaunchScope): NodeJS.Platform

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
      requireFreshPtyLiveness?: boolean
      includeVisualLayouts?: boolean
      takes?: (filedIn: string) => boolean
      alternateScreenGridPreviews?: boolean
    } = {}
  ): Promise<RuntimeTerminalListResult> {
    return this.terminalList.list(worktreeSelector, limit, opts)
  }

  inspectTerminalProcessIncarnationLiveness(
    ...args: Parameters<WorkerTerminalProcessExitProof['inspectLiveness']>
  ): ReturnType<WorkerTerminalProcessExitProof['inspectLiveness']> {
    return this.workerExitProof.inspectLiveness(...args)
  }

  resolveOrchestrationAgentLauncher(
    ...args: Parameters<WorkerAgentLaunchers['resolve']>
  ): ReturnType<WorkerAgentLaunchers['resolve']> {
    return this.workerAgentLaunchers.resolve(...args)
  }

  resolveOrchestrationAgentLauncherForTarget(
    ...args: Parameters<WorkerAgentLaunchers['resolveForTarget']>
  ): ReturnType<WorkerAgentLaunchers['resolveForTarget']> {
    return this.workerAgentLaunchers.resolveForTarget(...args)
  }

  probeOrchestrationOpenCodeModelLaunchSupport(
    ...args: Parameters<WorkerAgentLaunchers['probeOpenCodeModelSupport']>
  ): Promise<boolean> {
    return this.workerAgentLaunchers.probeOpenCodeModelSupport(...args)
  }

  validateOrchestrationAgentLauncher(
    ...args: Parameters<WorkerAgentLaunchers['assertEnabled']>
  ): void {
    this.workerAgentLaunchers.assertEnabled(...args)
  }

  resolveActiveWorktreeContext(): Promise<ActiveWorkspaceContext | null> {
    return this.activeWorkspaceContext.resolve()
  }

  recordInProcessPtyExit(processIncarnation: string): void {
    this.workerExitProof.recordInProcessExit(processIncarnation)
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
