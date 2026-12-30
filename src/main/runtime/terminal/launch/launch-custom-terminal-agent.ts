import type { CustomTerminalAgentLaunchParams } from '#shared/rpc-contract/agent-launch/custom-terminal-agent-launch-params'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import { normalizeCustomTerminalAgents } from '#shared/agent-launch/catalog/custom-terminal-agent'
import { buildCustomTerminalStartupPlan } from '#shared/agent-launch/startup/custom-terminal-startup'
import { resolveStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import { isGitBashAvailableAsync } from '../../../pty/shell-startup/git-bash'
import { InvalidArgumentError } from '../../rpc/core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { agentLaunchPlatformForScope } from './agent-launch-scope-runtime'

export async function launchCustomTerminalAgentOnHost(
  runtime: OrcaRuntimeService,
  params: CustomTerminalAgentLaunchParams,
  options: { userAct?: boolean } = {}
): Promise<{ terminal: RuntimeTerminalCreate }> {
  const store = runtime.parts.host.requireStore()
  const settings = store.getSettings()
  const scope = await runtime.parts.catalog.showTerminalWorkspaceLaunchScope(params.worktree)
  const platform = agentLaunchPlatformForScope(store, scope)

  const entry = normalizeCustomTerminalAgents(settings.customTerminalAgents, platform).find(
    (candidate) => candidate.id === params.customAgentId
  )
  if (!entry) {
    throw new InvalidArgumentError(
      `Unknown custom terminal agent "${params.customAgentId}" on this host.`
    )
  }

  const localWindowsShell = resolveLocalWindowsAgentStartupShell({
    platform,
    isRemote: Boolean(scope.connectionId),
    terminalWindowsShell: settings.terminalWindowsShell,
    ...(platform === 'win32' && !scope.connectionId
      ? { gitBashAvailable: await isGitBashAvailableAsync() }
      : {})
  })
  const shell = resolveStartupShell(platform, localWindowsShell)
  const plan = buildCustomTerminalStartupPlan({
    entry,
    ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
    platform,
    shell
  })
  if (!plan.ok) {
    throw new InvalidArgumentError(plan.error)
  }

  const terminal = await runtime.parts.launches.createTerminal(`id:${scope.id}`, {
    command: plan.command,
    ...(plan.env ? { env: plan.env } : {}),
    title: entry.label,
    customTerminalAgentId: entry.id,
    viewMode: 'terminal',
    ...(params.cwd ? { cwd: params.cwd } : {}),
    ...(params.targetGroupId ? { targetGroupId: params.targetGroupId } : {}),
    ...(params.presentation
      ? { presentation: params.presentation, activate: params.presentation === 'focused' }
      : {}),
    ...(options.userAct === false ? {} : { wslUserAct: true as const })
  })
  const publicTerminal = { ...terminal }
  delete publicTerminal.savedStartupCwd
  return { terminal: publicTerminal }
}
