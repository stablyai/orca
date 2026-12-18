import { OrcaRuntimeWithResolveWorktreeRemovalTarget } from '../../workspaces/workspace-removal-target'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  OPENCODE_RESUME_PREFERENCES_REFUSAL,
  type AgentSessionSurfaceBinding,
  type AgentLaunchPreferences,
  type RuntimeAgentSessionRpcCaller,
  type RuntimeEnsureAgentSessionRequest,
  type RuntimeEnsureAgentSessionResult
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  canonicalizeAgentSessionIdentity,
  type ProviderExecutionNamespace
} from '../../agent-session/ownership/agent-session-claim-identity'
import { agentSessionClaimKey } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { assertClientConnected } from '../../client/runtime-client-disconnect'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { createIdempotentCallback } from '../../terminal/launch/pty-spawn-commit-callback'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import {
  agentLaunchQuotingShell,
  localAgentHostPlatform
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { withAgentSessionAccountEnv } from '../../agent-session/environment/agent-session-account-env'
import { resolveWslHostAgentResumeInputs } from '../../terminal/launch/wsl-host-agent-terminal-launch'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveSavedRestoreLaunchRecipe } from './saved-restore-launch-recipe'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import {
  resolveTuiAgentLaunchRawArgs,
  resolveTuiAgentLaunchEnv
} from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'

export abstract class OrcaRuntimeWithGetAgentSessionExecutionNamespace extends OrcaRuntimeWithResolveWorktreeRemovalTarget {
  protected getAgentSessionExecutionNamespace(
    workspace: TerminalWorkspaceLaunchScope,
    agent: TuiAgent
  ): ProviderExecutionNamespace | null {
    if (workspace.connectionId) {
      // SSH target ids are not execution-namespace proof; keep legacy launches until attested routes can join claims.
      return null
    }
    const wsl = parseWslUncPath(workspace.path)
    const principal =
      typeof process.getuid === 'function'
        ? `uid:${process.getuid()}`
        : `user:${process.env.USERNAME ?? ''}`
    return {
      machine: wsl ? 'wsl-host' : `native:${process.platform}`,
      principal,
      container: wsl ? `wsl:${wsl.distro.toLocaleLowerCase('en-US')}` : 'native',
      // Merging account roots may conflict conservatively but cannot admit two TUIs owning one provider session.
      providerRoot: `profile-default:${agent}`
    }
  }

  protected async executionOwnerSupportsAgentSessionOperation(
    workspace: TerminalWorkspaceLaunchScope,
    operation: 'resume' | 'create',
    signal?: AbortSignal
  ): Promise<boolean> {
    // Unavailable SSH routes are not proof of an old owner; preserve the structured failure.
    const provider = workspace.connectionId ? null : this.getLocalProvider()
    if (!provider) {
      return true
    }
    const probe =
      operation === 'resume'
        ? provider.supportsAgentSessionClaims
        : provider.supportsAgentSessionCreateOperations
    if (!probe) {
      // Local in-process PTYs need no wire negotiation.
      return true
    }
    try {
      return (await probe.call(provider, { signal })) === true
    } catch {
      // Why: this read-only check has not launched anything, so the old route remains safe.
      return false
    }
  }

  protected toAgentSessionOptions(
    preferences: AgentLaunchPreferences | undefined
  ): Record<string, string> | undefined {
    if (!preferences) {
      return undefined
    }
    const options = {
      ...(preferences.model ? { model: preferences.model } : {}),
      ...(preferences.effort ? { effort: preferences.effort } : {}),
      ...(preferences.mode ? { mode: preferences.mode } : {})
    }
    return Object.keys(options).length > 0 ? options : undefined
  }

  /** A saved restore replays the source pane as this host ran it; History and other user resumes keep current settings. */
  private savedRestoreRecipe(
    worktreeId: string,
    request: Extract<RuntimeEnsureAgentSessionRequest, { kind: 'explicit' }>
  ): SleepingAgentLaunchConfig {
    // Why the source pane: a Wake opens a new tab, so `placement` names a pane that never ran it.
    const { tabId, leafId } = request.placement ?? {}
    const sourcePaneKey =
      request.restoreSourcePaneKey ??
      // A legacy non-UUID leaf names no saved record, so it gets the no-note rule instead of throwing.
      (tabId && !tabId.includes(':') && leafId && isTerminalLeafId(leafId)
        ? makePaneKey(tabId, leafId)
        : null)
    const record = sourcePaneKey
      ? this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey?.[
          sourcePaneKey
        ]
      : undefined
    return resolveSavedRestoreLaunchRecipe({
      agent: request.agent,
      providerSession: request.providerSession,
      record: record && worktreeIdsEqual(record.worktreeId, worktreeId) ? record : undefined,
      liveRow: sourcePaneKey
        ? this.getAgentProviderSessionRowsForPaneFn?.(sourcePaneKey).find(
            (row) => row.paneKey === sourcePaneKey
          )
        : undefined
    })
  }

  private readonly sessionResumes = new Map<string, PrioritySemaphore>()

  private enabledResumeSettings(agent: TuiAgent) {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    const settings = this.store.getSettings()
    if (!isTuiAgentEnabled(agent, settings.disabledTuiAgents)) {
      throw new Error('Selected agent is disabled. Choose an enabled agent before resuming.')
    }
    return settings
  }

  private async acquireSessionRegistration(key: string, signal?: AbortSignal) {
    const queue = this.sessionResumes.get(key) ?? new PrioritySemaphore(1)
    this.sessionResumes.set(key, queue)
    const release = await queue.acquire(0, signal).catch((error: unknown) => {
      assertClientConnected(signal)
      throw error
    })
    return () => {
      if (queue.pendingCount === 0) {
        this.sessionResumes.delete(key)
      }
      release()
    }
  }

  protected agentSessionRegistration(
    { agentSessionClaim: claim, signal }: TerminalCreateOptions,
    surface: AgentSessionSurfaceBinding
  ) {
    if (!claim) {
      return
    }
    const key = `${agentSessionClaimKey(claim)}:${claim.worktreeScopeDigest}`
    let finish: (() => void) | undefined
    return {
      // The claim can become visible before its pane. A fresh retry still holds the same turn.
      afterAdmission: async () => {
        assertClientConnected(signal)
        finish ??= await this.acquireSessionRegistration(key, signal)
        assertClientConnected(signal)
        this.enabledResumeSettings(claim.agent)
        return { agentSessionEnsure: { claim, surface } }
      },
      release: createIdempotentCallback(() => finish?.())
    }
  }

  async ensureAgentSession(
    request: RuntimeEnsureAgentSessionRequest,
    _caller: RuntimeAgentSessionRpcCaller = {}
  ): Promise<RuntimeEnsureAgentSessionResult> {
    if (request.kind === 'automatic') {
      // Legacy renderer sleep records are migration evidence, not host authority.
      throw new Error('agent_session_resume_not_authorized')
    }
    if (
      request.agent === 'opencode' &&
      Object.values(request.launchPreferences ?? {}).some((value) => value !== undefined)
    ) {
      throw new OrchestrationError('capability_unsupported', OPENCODE_RESUME_PREFERENCES_REFUSAL)
    }
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    // An explicit ensure is the caller's own act (automatic is refused above), as its spawn below.
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(request.worktree, undefined, {
      wslUserAct: true
    })
    const namespace = this.getAgentSessionExecutionNamespace(workspace, request.agent)
    if (
      !namespace ||
      !(await this.executionOwnerSupportsAgentSessionOperation(workspace, 'resume', _caller.signal))
    ) {
      // Why: the renderer still holds the exact old request and may retry it before any side effect.
      throw new Error('agent_session_legacy_required')
    }
    // Choose SSH compatibility before canonicalizing paths that belong to the execution owner.
    const identity = canonicalizeAgentSessionIdentity(request.agent, request.providerSession)
    const claim = this.agentSessionClaimSigner.createClaim({
      namespace,
      identity,
      canonicalWorktreeId: workspace.id
    })
    const settings = this.enabledResumeSettings(request.agent)
    const launchRuntime = this.resolveAgentLaunchRuntime(workspace, request.agent)
    const { platform } = launchRuntime
    const shell = agentLaunchQuotingShell(launchRuntime)
    // Use the resolved PTY route, not display repo metadata that may belong to another host.
    const isRemote = Boolean(workspace.connectionId)
    const restored =
      request.resumeOrigin === 'saved' ? this.savedRestoreRecipe(workspace.id, request) : undefined
    const startup = buildAgentResumeStartupPlan(
      resolveWslHostAgentResumeInputs({
        agent: request.agent,
        providerSession: identity.providerSession,
        cmdOverrides: settings.agentCmdOverrides ?? {},
        ...(restored ?? {
          agentArgs:
            request.agentArgs !== undefined
              ? request.agentArgs
              : resolveTuiAgentLaunchRawArgs(request.agent, settings, undefined, shell),
          agentEnv: resolveTuiAgentLaunchEnv(request.agent, settings)
        }),
        ompResumeFilePath: restored?.ompResumeFilePath ?? request.ompResumeFilePath,
        sessionOptions: this.toAgentSessionOptions(request.launchPreferences),
        sessionOptionsOverrideAgentArgs: Boolean(request.launchPreferences),
        platform,
        agentHostPlatform: isRemote
          ? undefined
          : localAgentHostPlatform(platform, launchRuntime.pty.shellOverride),
        shell,
        isRemote
      })
    )
    if (!startup) {
      throw new Error('agent_session_identity_required')
    }
    assertClientConnected(_caller.signal)
    const terminal = await this.createTerminal(`id:${workspace.id}`, {
      ...(_caller.holder ? { holder: _caller.holder } : {}),
      // Only the agent-session RPC reaches here: the caller's own act.
      wslUserAct: true,
      command: startup.launchCommand,
      env: withAgentSessionAccountEnv(startup.env, request.accountEnv),
      launchConfig: startup.launchConfig,
      startupCommandDelivery: startup.startupCommandDelivery,
      launchAgent: request.agent,
      // Host-built resumes must name their session so readers can address it.
      resumeProviderSession: identity.providerSession,
      ...(request.resumeOrigin ? { resumeOrigin: request.resumeOrigin } : {}),
      terminalImageViewerSupported: _caller.terminalImageViewerSupported,
      launchRuntime,
      terminalKittyKeyboardProtocol: request.terminalKittyKeyboardProtocol,
      terminalColorQueryReplies: request.terminalColorQueryReplies,
      terminalViewAttributes: request.terminalViewAttributes,
      presentation: request.presentation ?? 'background',
      tabId: request.placement?.tabId,
      leafId: request.placement?.leafId,
      agentSessionClaim: claim,
      ...(request.spawnIntent ? { spawnIntent: request.spawnIntent } : {}),
      signal: _caller.signal
    })
    return {
      terminal,
      disposition: terminal.agentSessionDisposition ?? 'created'
    }
  }
}
