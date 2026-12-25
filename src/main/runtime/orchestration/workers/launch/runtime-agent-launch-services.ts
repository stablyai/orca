import type { ExactWorkerProviderSession } from '../../../../../shared/orchestration/workers/orchestration-worker-output'
import type { AgentLaunchScope } from '../../../session-tabs/chat/runtime-structured-session-tabs'
import { OrcaRuntimeWithWriteTerminalAgentPrompt } from '../../../terminal/input/terminal-agent-prompt'
import { ActiveWorkspaceContextResolver } from '../../../terminal/wait/active-workspace-context'
import type { ActiveWorkspaceContext } from '../../../terminal/wait/active-worktree-context-fallback'
import { SetupTerminalCompletion } from '../../../terminal/wait/setup-terminal-completion'
import { WorkerTerminalProcessExitProof } from '../../terminal-authority/release/worker-terminal-process-exit-proof'
import { WorkerTerminalProviderSession } from '../transcripts/worker-terminal-provider-session'
import { WorkerAgentLaunchers } from './worker-agent-launchers'

/** What an agent launch asks this runtime: the focused workspace, the agent, its setup, and what its process became. */
export abstract class RuntimeAgentLaunchServices extends OrcaRuntimeWithWriteTerminalAgentPrompt {
  protected readonly workerExitProof = new WorkerTerminalProcessExitProof({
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

  private readonly setupTerminals = new SetupTerminalCompletion({
    getPtyIdForHandle: (handle) => this.getTerminalPtyIdForHandle(handle),
    completionTokens: this.setupCompletionTokenByPtyId,
    readRecentOutput: (ptyId) => this.recentPtyOutputs.read(ptyId),
    readRecordedExitCode: (ptyId) => this.ptysById.get(ptyId)?.lastExitCode ?? null,
    subscribeToTerminalData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
    waitForTerminal: (handle, options) => this.waitForTerminal(handle, options)
  })

  private readonly workerProviderSession = new WorkerTerminalProviderSession({
    getPaneKey: (handle) => this.getTerminalPaneKey(handle),
    getProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
    getPtyId: (handle) => this.getTerminalAgentStatusPtyId(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId),
    getPaneStatuses: (paneKey) => this.publicPaneStatusFn?.(paneKey) ?? []
  })

  protected abstract getAgentLaunchPlatformForWorkspace(scope: AgentLaunchScope): NodeJS.Platform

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

  startsOrchestrationAgentOnNativeHost(
    ...args: Parameters<WorkerAgentLaunchers['startsOnNativeHost']>
  ): Promise<boolean> {
    return this.workerAgentLaunchers.startsOnNativeHost(...args)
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

  isSetupTerminalRunning(handle: string): boolean {
    return this.setupTerminals.isRunning(handle)
  }

  waitForSetupTerminalCompletion(
    handle: string,
    signal?: AbortSignal
  ): Promise<{ exitCode: number | null }> {
    return this.setupTerminals.waitForCompletion(handle, signal)
  }

  getExactWorkerProviderSession(
    handle: string,
    observedAfter: number
  ): ExactWorkerProviderSession | null {
    return this.workerProviderSession.getExact(handle, observedAfter)
  }
}
