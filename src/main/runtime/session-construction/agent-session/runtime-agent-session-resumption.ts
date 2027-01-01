import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import { toAgentSessionOptions } from './agent-session-launch-options'
import { executionOwnerSupportsAgentSessionOperation } from './agent-session-owner-support'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  OPENCODE_RESUME_PREFERENCES_REFUSAL,
  type RuntimeAgentSessionRpcCaller,
  type RuntimeEnsureAgentSessionRequest,
  type RuntimeEnsureAgentSessionResult
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  canonicalizeAgentSessionIdentity,
  type AgentSessionClaimSigner,
  type ProviderExecutionNamespace
} from '../../agent-session/ownership/agent-session-claim-identity'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { customAgentIdOfLaunch } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import {
  agentLaunchQuotingShell,
  localAgentHostPlatform,
  type AgentLaunchRuntime
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { withAgentSessionAccountEnv } from '../../agent-session/environment/agent-session-account-env'
import { resolveWslHostAgentResumeInputs } from '../../terminal/launch/wsl-host-agent-terminal-launch'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveSavedRestoreLaunchRecipe } from './saved-restore-launch-recipe'
import { hasExplicitTuiLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { installedOpenCode2Command } from '../../../opencode2/installed-opencode2-command'
import { resolveLocalLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { applyAgentCopy, findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import {
  resolveTuiAgentLaunchRawArgs,
  resolveTuiAgentLaunchEnv
} from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'

type RuntimeAgentSessionResumptionHost = {
  getStore(): RuntimeStore | null
  getLocalProvider(): IPtyProvider | null
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  readProviderSessionRows(paneKey: string): AgentStatusIpcPayload[] | undefined
  resolveLaunchScope(
    selector: string,
    options: { wslUserAct?: boolean }
  ): Promise<TerminalWorkspaceLaunchScope>
  createClaim: AgentSessionClaimSigner['createClaim']
  resolveAgentLaunchRuntime(
    workspace: TerminalWorkspaceLaunchScope,
    agent: TuiAgent
  ): AgentLaunchRuntime
  createTerminal(selector: string, options: TerminalCreateOptions): Promise<RuntimeTerminalCreate>
}

/** Resumes a recorded agent session in a terminal, claiming it so that no second one owns it. */
export class RuntimeAgentSessionResumption {
  constructor(private readonly host: RuntimeAgentSessionResumptionHost) {}

  private getExecutionNamespace(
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

  /** A saved restore replays the source pane as this host ran it; History and other user resumes keep current settings. */
  private savedRestoreRecipe(
    worktreeId: string,
    request: Extract<RuntimeEnsureAgentSessionRequest, { kind: 'explicit' }>,
    settings: Parameters<typeof resolveSavedRestoreLaunchRecipe>[0]['settings']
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
      ? this.host.getWorkspaceSession(worktreeId)?.sleepingAgentSessionsByPaneKey?.[sourcePaneKey]
      : undefined
    return resolveSavedRestoreLaunchRecipe({
      agent: request.agent,
      providerSession: request.providerSession,
      record: record && worktreeIdsEqual(record.worktreeId, worktreeId) ? record : undefined,
      liveRow: sourcePaneKey
        ? this.host
            .readProviderSessionRows(sourcePaneKey)
            ?.find((row) => row.paneKey === sourcePaneKey)
        : undefined,
      settings
    })
  }

  async ensure(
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
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    // An explicit ensure is the caller's own act (automatic is refused above), as its spawn below.
    const workspace = await this.host.resolveLaunchScope(request.worktree, {
      wslUserAct: true
    })
    const namespace = this.getExecutionNamespace(workspace, request.agent)
    if (
      !namespace ||
      !(await executionOwnerSupportsAgentSessionOperation(
        workspace,
        'resume',
        () => this.host.getLocalProvider(),
        _caller.signal
      ))
    ) {
      // Why: the renderer still holds the exact old request and may retry it before any side effect.
      throw new Error('agent_session_legacy_required')
    }
    // Choose SSH compatibility before canonicalizing paths that belong to the execution owner.
    const identity = canonicalizeAgentSessionIdentity(request.agent, request.providerSession)
    const claim = this.host.createClaim({
      namespace,
      identity,
      canonicalWorktreeId: workspace.id
    })
    const savedSettings = store.getSettings()
    // A copy resumes with its own launch setup; one deleted since refuses before any terminal exists.
    const copyId = request.launchPreferences?.agentCopy
    const copy = copyId ? findAgentCopy(savedSettings, copyId) : undefined
    if (copyId && copy?.agent !== request.agent) {
      throw new Error(`Unknown agent copy "${copyId}"`)
    }
    const settings = copy ? applyAgentCopy(savedSettings, copy) : savedSettings
    const launchRuntime = this.host.resolveAgentLaunchRuntime(workspace, request.agent)
    const { platform } = launchRuntime
    const shell = agentLaunchQuotingShell(launchRuntime)
    // Use the resolved PTY route, not display repo metadata that may belong to another host.
    const isRemote = Boolean(workspace.connectionId)
    const restored =
      request.resumeOrigin === 'saved'
        ? this.savedRestoreRecipe(workspace.id, request, settings)
        : undefined
    // Turning off built-in Claude leaves custom agents on.
    if (
      !customAgentIdOfLaunch(restored) &&
      !isTuiAgentEnabled(request.agent, settings.disabledTuiAgents)
    ) {
      throw new Error('Selected agent is disabled. Choose an enabled agent before resuming.')
    }
    const installedCommand =
      request.agent === 'opencode2' &&
      !restored?.agentCommand?.trim() &&
      !hasExplicitTuiLaunchCommand(settings, request.agent)
        ? await installedOpenCode2Command(
            resolveLocalLaunchRuntime({ launchRuntime }, workspace, store).wsl?.distro ?? null
          )
        : undefined
    const startup = buildAgentResumeStartupPlan(
      resolveWslHostAgentResumeInputs({
        agent: request.agent,
        providerSession: identity.providerSession,
        cmdOverrides: {
          ...settings.agentCmdOverrides,
          ...(installedCommand ? { [request.agent]: installedCommand } : {})
        },
        ...(restored ?? {
          agentCopy: copyId,
          agentArgs:
            request.agentArgs !== undefined
              ? request.agentArgs
              : resolveTuiAgentLaunchRawArgs(request.agent, settings, undefined, shell),
          agentEnv: resolveTuiAgentLaunchEnv(request.agent, settings)
        }),
        ompResumeFilePath: restored?.ompResumeFilePath ?? request.ompResumeFilePath,
        keepForkArg: !restored,
        sessionOptions: toAgentSessionOptions(request.launchPreferences),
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
    if (_caller.signal?.aborted) {
      throw new Error('client_disconnected')
    }
    const terminal = await this.host.createTerminal(`id:${workspace.id}`, {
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
      colorDevice: _caller.colorDevice,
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
