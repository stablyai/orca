import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  parseExecutionHostId,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { resolveWslDefaultDistro } from '../../../wsl/discovery/wsl-default-distro'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { discoverCommitMessageModelsLocal } from '../../../text-generation/commit-message-text-generation'
import type { DiscoverCommitMessageModelsResult } from '../../../text-generation/source-control-text-generation-types'
import { resolveHostAgentBaseEnvironment } from '../../agent-session/environment/structured-agent-shell-environment'
import { newWorktreeLaunchScope, resolveAgentLaunchRuntime } from './agent-launch-scope-runtime'
import { discoverDoubaoSshModels } from './doubao-ssh-model-discovery'

export async function discoverDoubaoLaunchModels(
  runtime: OrcaRuntimeService,
  target: { repo: string } | { worktree: string; expectedConnectionId?: string },
  commandOverride?: string
): Promise<DiscoverCommitMessageModelsResult> {
  const store = runtime.requireStore()
  const settings = store.getSettings()
  const expectedConnectionId = 'worktree' in target ? target.expectedConnectionId : undefined
  const scope =
    'repo' in target
      ? newWorktreeLaunchScope(await runtime.showRepo(target.repo), settings)
      : await runtime.resolveTerminalWorkspaceLaunchScope(target.worktree, undefined, {
          readOnly: true,
          requiredHostId: expectedConnectionId
            ? toSshExecutionHostId(expectedConnectionId)
            : undefined
        })
  const owner = scope.repo ?? scope.folderWorkspace
  const host = parseExecutionHostId(owner?.executionHostId)
  if (
    owner?.orcadRetained ||
    (owner?.executionHostId && !host) ||
    (expectedConnectionId && scope.connectionId !== expectedConnectionId) ||
    (owner?.connectionId && (host?.kind === 'runtime' || host?.kind === 'local')) ||
    (host?.kind === 'ssh' && host.targetId !== scope.connectionId)
  ) {
    return {
      success: false,
      error: 'Doubao model discovery requires a connection to the runtime serving this workspace.'
    }
  }
  const launch = resolveAgentLaunchRuntime(store, scope, undefined, 'doubao')
  const agentEnv = {
    ...resolveTuiAgentLaunchEnv('doubao', settings, launch.platform),
    DOUBAO_CLI_NO_UPDATE_CHECK: '1'
  }
  const configuredCommand = settings.agentCmdOverrides?.doubao
  if (scope.connectionId) {
    return discoverDoubaoSshModels(scope.connectionId, scope.path, configuredCommand, agentEnv)
  }
  const wslShell = isWslShellName(launch.pty.shellOverride)
  let distro = wslDistroForCommand(
    scope.path,
    wslShell ? (launch.pty.terminalWindowsWslDistro ?? undefined) : undefined
  )
  if (process.platform === 'win32' && !distro && (wslShell || launch.platform === 'linux')) {
    const defaultDistro = await resolveWslDefaultDistro()
    if (typeof defaultDistro !== 'string') {
      return {
        success: false,
        error: 'Could not resolve the default WSL distribution for Doubao model discovery.'
      }
    }
    distro = defaultDistro
  }
  return discoverCommitMessageModelsLocal(
    'doubao',
    distro ? undefined : await resolveHostAgentBaseEnvironment(settings),
    (host?.kind === 'runtime' ? undefined : commandOverride) ?? configuredCommand,
    {
      cwd: scope.path,
      wslDistro: distro ?? undefined,
      agentEnv
    }
  )
}
