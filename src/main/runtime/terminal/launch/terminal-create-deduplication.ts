import { agentPromptRidesLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TerminalWorkspaceCreationEvidence } from './terminal-workspace-scope'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  RuntimeAgentSessionRpcCaller,
  RuntimeCreateAgentSessionRequest,
  RuntimeCreateAgentSessionResult,
  RuntimeEnsureAgentSessionRequest,
  RuntimeEnsureAgentSessionResult
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { firstSizeFor, type FirstSize, type FirstSizePane } from '../../../pty/pane/pty-first-size'
import { RuntimeAgentSessionCreation } from '../../session-construction/agent-session/runtime-agent-session-creation'
import { RuntimeAgentSessionResumption } from '../../session-construction/agent-session/runtime-agent-session-resumption'
import { OrcaRuntimeWithResolveWorktreeRemovalTarget } from '../../workspaces/workspace-removal-target'
import { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import type { TerminalPaneWaits } from '../view/terminal-pane-waits'
import { RemoteTerminalCreates } from './remote-terminal-creates'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { WorktreeCreateDedupeOptions } from '../../workspaces/creation/worktree-create-idempotency'
import { ownerSurfacing } from './terminal-presentation'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { getRegisteredSshState } from '../../../ssh/targets/ssh-target-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { resolveWorktreeLaunchHost } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TerminalCreateOptions } from './terminal-create-options'

export abstract class OrcaRuntimeWithTerminalCreateDeduplication extends OrcaRuntimeWithResolveWorktreeRemovalTarget {
  private readonly remoteTerminalCreates = new RemoteTerminalCreates({
    resolveLaunchScope: (selector, options) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, options),
    getPtyController: () => this.ptyController,
    adoptTerminalHandle: (ptyId, handle) => this.providerTerminalHandles.adopt(ptyId, handle),
    recordPty: (ptyId, worktreeId, fields) => this.recordPtyWorktree(ptyId, worktreeId, fields),
    issueHandle: (pty) => this.issuePtyHandle(pty),
    reattach: (ptyId) => this.mainDaemonAttachments.reconcile(ptyId)
  })

  private readonly agentLaunchPreparation = new RuntimeAgentLaunchPreparation({
    getStore: () => this.store,
    getRuntimeId: () => this.runtimeId,
    getAccounts: () => this.accounts,
    ensureStructuredAgentSessionHost: () => this.ensureStructuredAgentSessionHost()
  })

  private readonly agentSessionCreation = new RuntimeAgentSessionCreation({
    getStore: () => this.store,
    getRuntimeId: () => this.runtimeId,
    getLocalProvider: () => this.getLocalProvider(),
    resolveLaunchScope: (selector, options) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, options),
    resolveStartupCwd: (workspace, cwd) => this.resolveWorkspaceTerminalStartupCwd(workspace, cwd),
    createTerminal: (selector, options) => this.createTerminal(selector, options),
    reconcileTerminalCreate: (...args) => this.remoteTerminalCreates.reconcile(...args)
  })

  private readonly agentSessionResumption = new RuntimeAgentSessionResumption({
    getStore: () => this.store,
    getLocalProvider: () => this.getLocalProvider(),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    readProviderSessionRows: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey),
    resolveLaunchScope: (selector, options) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, options),
    createClaim: (claim) => this.agentSessionClaimSigner.createClaim(claim),
    resolveAgentLaunchRuntime: (workspace, agent) =>
      this.resolveAgentLaunchRuntime(workspace, agent),
    createTerminal: (selector, options) => this.createTerminal(selector, options)
  })

  abstract resolveWorkspaceTerminalStartupCwd(
    workspace: Pick<TerminalWorkspaceLaunchScope, 'path'>,
    requestedCwd?: string | null
  ): string | undefined
  protected abstract buildTerminalWorkspaceEnv(
    scope: TerminalWorkspaceLaunchScope,
    baseEnv: Record<string, string>,
    agentTeamsEnv?: Record<string, string>
  ): Record<string, string>
  abstract getAuthoritativeWindowId(missingWindowMessage?: string): number
  abstract readonly paneWaits: TerminalPaneWaits

  createAgentSession(
    request: RuntimeCreateAgentSessionRequest,
    caller?: RuntimeAgentSessionRpcCaller
  ): Promise<RuntimeCreateAgentSessionResult> {
    return this.agentSessionCreation.create(request, caller)
  }

  ensureAgentSession(
    request: RuntimeEnsureAgentSessionRequest,
    caller?: RuntimeAgentSessionRpcCaller
  ): Promise<RuntimeEnsureAgentSessionResult> {
    return this.agentSessionResumption.ensure(request, caller)
  }

  dedupeTerminalCreate(
    ...args: Parameters<RemoteTerminalCreates['dedupe']>
  ): Promise<RuntimeTerminalCreate> {
    return this.remoteTerminalCreates.dedupe(...args)
  }

  resolveAgentTerminalCreateOptions(
    ...args: Parameters<RuntimeAgentLaunchPreparation['resolveCreateOptions']>
  ): Promise<TerminalCreateOptions> {
    return this.agentLaunchPreparation.resolveCreateOptions(...args)
  }

  checkFreshTerminalStart(
    ...args: Parameters<RuntimeAgentLaunchPreparation['checkFreshStart']>
  ): Promise<void> {
    return this.agentLaunchPreparation.checkFreshStart(...args)
  }

  /** The first grid of a terminal this process starts in `pane`, from what its windows last measured. */
  protected firstPaneSize(pane: FirstSizePane): FirstSize {
    return firstSizeFor(this.getWorkspaceSessionForWorktree(pane.workspaceId), pane, {
      byGroupId: this.windowPublishers.grids.byGroupId ?? this.terminalGroupGridSizes,
      singleGroup:
        this.windowPublishers.grids.singleGroupFor(
          this.windowPublishers.views.windowIdFor(pane.workspaceId),
          this.authoritativeWindowId
        ) ?? this.singleGroupWorkspaceGridSize
    })
  }

  /** A create's scope: its `wslUserAct` lets the folder check start a stopped WSL distro. */
  protected resolveTerminalCreateLaunchScope(
    selector: string,
    opts: { wslUserAct?: boolean },
    ...[createdWorktree, resolvedWorktree, resolvedFolder]: TerminalWorkspaceCreationEvidence
  ): Promise<TerminalWorkspaceLaunchScope> {
    return this.resolveTerminalWorkspaceLaunchScope(
      selector,
      createdWorktree,
      { wslUserAct: opts.wslUserAct === true },
      resolvedWorktree,
      resolvedFolder
    )
  }

  getPtyExecutionHostMetadata(
    ptyId: string | null
  ): Pick<RuntimeTerminalCreate, 'executionHostId' | 'hostPlatform' | 'incarnationId'> {
    if (!ptyId) {
      return {}
    }
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return {}
    }
    if (pty.connectionId) {
      const remotePlatform = getRegisteredSshState(pty.connectionId)?.remotePlatform
      return {
        executionHostId: toSshExecutionHostId(pty.connectionId),
        ...(pty.incarnationId ? { incarnationId: pty.incarnationId } : {}),
        ...(remotePlatform ? { hostPlatform: remotePlatform } : {})
      }
    }
    return {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      ...(pty.incarnationId ? { incarnationId: pty.incarnationId } : {}),
      hostPlatform: pty.isWsl || pty.wslDistro ? 'linux' : process.platform
    }
  }

  protected deliverTerminalStartupFollowup(
    terminal: RuntimeTerminalCreate,
    opts: TerminalCreateOptions,
    adoptedStablePane: boolean
  ): RuntimeTerminalCreate {
    const followup = opts.startupFollowup
    if (adoptedStablePane) {
      followup?.onSettled?.(false)
    } else if (followup) {
      const { assertBeforePromptWrite } = followup
      const assertContinuation = () => {
        assertBeforePromptWrite?.()
        if (
          !terminal.ptyId ||
          this.terminalRunFacts.readLastTypedInputAt(terminal.ptyId) !== null
        ) {
          throw new Error('pane_restart_input_held')
        }
      }
      const deliver = () =>
        this.deliverStartupFollowup(terminal.handle, followup, {
          terminalCreation: terminal,
          manualContinuation: followup.manualContinuation,
          signal: followup.manualContinuation?.signal,
          assertContinuation: assertBeforePromptWrite && assertContinuation,
          ...(opts.signal ? { signal: opts.signal } : {})
        })
      const accepted = followup.workerBound
        ? followup.workerBound.then((bound) => bound && deliver())
        : deliver()
      void accepted.then(followup.onSettled)
    }
    return terminal
  }

  async launchAgentTerminal(
    worktreeSelector: string,
    opts: {
      agent: TuiAgent
      prompt: string
      title?: string
      agentArgs?: string | null
      sessionOptions?: Readonly<Record<string, SessionOptionValue>>
      extraAgentArgs?: string
      suppressStartupUpdatePrompt?: boolean
      /** Run now is the user's act; a scheduled run is background and a stopped WSL distro holds it. */
      wslUserAct?: true
      surfaceOwner?: false
      /** Its caller gave up: no terminal spawns and no prompt is delivered after this aborts. */
      signal?: AbortSignal
      /** Reports whether `prompt` rode the launch line; when given, the caller delivers an uncarried prompt. */
      onStartupPromptCarry?: (carried: boolean) => void
    },
    resolvedTarget?: { worktree: ResolvedWorktree; repo: Repo; folderWorkspace?: FolderWorkspace }
  ): Promise<RuntimeTerminalCreate> {
    const worktree =
      resolvedTarget?.worktree ?? (await this.resolveGitWorktreeSelector(worktreeSelector))
    // Repo ids are host-blind; resolve against the worktree owner before quoting its launch (#11163).
    const resolution = resolveWorktreeLaunchHost(this.store?.getRepos() ?? [], worktree)
    if (resolution.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const repo = resolvedTarget?.repo ?? resolution.repo ?? this.store?.getRepo(worktree.repoId)
    if (!repo) {
      throw new Error('Repository for the selected workspace is no longer available.')
    }
    const prompt = opts.prompt.trim()
    const commandPrompt = agentPromptRidesLaunchCommand(opts.agent)
    const terminal = await this.createTerminal(
      `id:${worktree.id}`,
      {
        startupAgent: opts.agent,
        ...(opts.agentArgs !== undefined ? { agentArgs: opts.agentArgs } : {}),
        ...(opts.sessionOptions !== undefined ? { sessionOptions: opts.sessionOptions } : {}),
        ...(opts.extraAgentArgs !== undefined ? { extraAgentArgs: opts.extraAgentArgs } : {}),
        ...(prompt && commandPrompt
          ? {
              startupPrompt: prompt,
              ...(opts.onStartupPromptCarry
                ? { onStartupPromptCarry: opts.onStartupPromptCarry }
                : {})
            }
          : {}),
        startupPromptCarry: 'force-line',
        startupPromptDelivery: 'auto-submit',
        ...(opts.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
        title: opts.title,
        ...(opts.wslUserAct ? { wslUserAct: true } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...ownerSurfacing(opts.surfaceOwner !== false)
      },
      undefined,
      worktree,
      resolvedTarget?.folderWorkspace
    )
    if (prompt && !commandPrompt) {
      void this.deliverStartupFollowup(
        terminal.handle,
        { agent: opts.agent, prompt },
        { terminalCreation: terminal, ...(opts.signal ? { signal: opts.signal } : {}) }
      )
    }
    return terminal
  }

  // Cellular handoff and CLI timeouts can lose worktree.create responses; join/reuse successes by clientMutationId and drop failures for fresh retries.
  dedupeWorktreeCreate<T>(options: WorktreeCreateDedupeOptions, run: () => Promise<T>): Promise<T> {
    return this.worktreeCreateIdempotency.run(options, run)
  }

  /** A spawn into a pane takes the handle an Agent-slept pane already answers to, else a new one. */
  protected handleForPaneSpawn(paneKey: string): string {
    return this.sleptAgents.handleForSpawn(paneKey) ?? this.terminalHandles.create()
  }
}
