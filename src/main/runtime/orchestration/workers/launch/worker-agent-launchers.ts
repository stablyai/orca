import { withAgentCopyOption } from '../../../../../shared/agent-launch/catalog/agent-copies'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { resolveAgentStartupPlanInputs } from '../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  resolveStartupShell,
  type AgentStartupShell
} from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getRepoRoutingConnectionId } from '../../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { resolveLocalWindowsAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { resolveOpenCodeModelLaunchRoute } from '../../../../opencode/model-launch/opencode-model-startup-plan'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../../pty/shell-startup/git-bash'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { RuntimeRepoSelector } from '../../../workspaces/catalog/runtime-repo-selector'
import type { WorkspaceLookups } from '../../../workspaces/catalog/workspace-lookups-contract'
import {
  newWorktreeLaunchScope,
  resolveAgentLaunchRuntime,
  resolveLocalLaunchRuntime
} from '../../../terminal/launch/agent-launch-scope-runtime'
import { OrchestrationError } from '../../orchestration-error'
import type { TerminalWorkspaceLaunchScope } from '../../terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { resolveConfiguredWorkerAgent } from './configured-worker-agent-selector'

export type WorkerAgentLaunchersHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  resolveRepoSelector(selector: RuntimeRepoSelector): Promise<Repo>
  resolveLaunchScope(worktreeSelector: string): Promise<TerminalWorkspaceLaunchScope>
  getLaunchPlatform: WorkspaceLookups['getAgentLaunchPlatformForWorkspace']
  getRuntimeId(): string
}

/** Which agent a worker start names, and whether this host can launch it. */
export class WorkerAgentLaunchers {
  constructor(private readonly host: WorkerAgentLaunchersHost) {}

  resolve(
    selector: string,
    platform: NodeJS.Platform = process.platform,
    shell?: AgentStartupShell
  ): TuiAgent | undefined {
    return resolveConfiguredWorkerAgent(
      selector,
      this.host.getStore()?.getSettings().agentCmdOverrides ?? {},
      platform,
      shell
    )
  }

  async resolveForTarget(
    selector: string,
    target: { repo?: string; worktree?: string }
  ): Promise<TuiAgent | undefined> {
    if (isTuiAgent(selector)) {
      return selector
    }
    const repo = target.repo ? await this.host.resolveRepoSelector(target.repo) : null
    // SAFETY: Forward an absent target unchanged; the existing resolver owns validation.
    const workspace = repo
      ? { repo, path: repo.path, connectionId: getRepoRoutingConnectionId(repo) }
      : await this.host.resolveLaunchScope(target.worktree!)
    const platform = this.host.getLaunchPlatform(workspace)
    const shell = resolveStartupShell(
      platform,
      resolveLocalWindowsAgentStartupShell({
        platform,
        isRemote: Boolean(workspace.connectionId),
        terminalWindowsShell: workspace.connectionId
          ? undefined
          : await resolveEffectiveWindowsTerminalShellAsync(
              this.host.getStore()?.getSettings().terminalWindowsShell
            )
      })
    )
    return this.resolve(selector, platform, shell)
  }

  /** Whether the target starts its agents on this host itself, where this host's model listing holds. */
  async startsOnNativeHost(
    agent: TuiAgent,
    target: { repo?: RuntimeRepoSelector; worktree?: string }
  ): Promise<boolean> {
    const store = this.host.requireStore()
    const scope = target.repo
      ? newWorktreeLaunchScope(
          await this.host.resolveRepoSelector(target.repo),
          store.getSettings()
        )
      : await this.host.resolveLaunchScope(target.worktree ?? '')
    const hostId = scope.folderWorkspace?.executionHostId ?? scope.repo?.executionHostId
    if (scope.connectionId || (hostId && hostId !== 'local')) {
      return false
    }
    const launchRuntime = resolveAgentLaunchRuntime(store, scope, undefined, agent)
    return (
      launchRuntime.platform === process.platform &&
      !resolveLocalLaunchRuntime({ launchRuntime }, scope, store).wsl
    )
  }

  async probeOpenCodeModelSupport(target: {
    worktree?: string
    model?: string
    /** An OpenCode copy's id: the probe checks the route with the copy's own command and env. */
    agentCopy?: string
  }): Promise<boolean> {
    if (!target.model || !target.worktree) {
      return false
    }
    const workspace = await this.host.resolveLaunchScope(target.worktree)
    const executionRepo = workspace?.repo
    if (
      workspace?.connectionId ||
      (executionRepo?.executionHostId && executionRepo.executionHostId !== 'local')
    ) {
      return false
    }
    const store = this.host.requireStore()
    const path = workspace?.path
    if (!path) {
      return false
    }
    // The launch's own platform, and `isWsl` from the path alone, as main read it.
    let launchRuntime
    try {
      launchRuntime = resolveAgentLaunchRuntime(store, workspace, undefined, 'opencode')
    } catch {
      return false
    }
    if (
      !target.model.trim() ||
      launchRuntime.platform !== process.platform ||
      parseWslUncPath(path)
    ) {
      return false
    }
    await resolveOpenCodeModelLaunchRoute({
      inputs: resolveAgentStartupPlanInputs({
        agent: 'opencode',
        settings: store.getSettings(),
        platform: launchRuntime.platform,
        isRemote: false,
        shell: undefined,
        sessionOptions: withAgentCopyOption({ model: target.model }, target.agentCopy)
      }),
      cwd: path,
      hostIdentity: this.host.getRuntimeId()
    })
    return true
  }

  assertEnabled(agent: TuiAgent): void {
    const settings = this.host.getStore()?.getSettings()
    if (!settings) {
      throw new Error('runtime_unavailable')
    }
    if (!isTuiAgentEnabled(agent, settings.disabledTuiAgents)) {
      throw new OrchestrationError(
        'agent_unconfigured',
        `Agent launcher ${agent} is disabled or unavailable.`
      )
    }
  }
}
