import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { getAgentExecutableStaticIdentity } from '#shared/agent-launch/catalog/agent-executable-identity'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { canonicalizeAgentLaunchExecutable } from '../../../preflight/agent-launch-executable-resolution'
import { mergeEnvAssignments } from '../../../agent-executable/local-agent-executable-resolution'

export type StepAgentLaunchVerificationInput = {
  agent: TuiAgent | undefined
  providerCommand: string | undefined
  launchCommand: string | undefined
  agentCommand: string | undefined
  configuredAgentCommand?: string
  shell: AgentStartupShell
  spawnEnv: Record<string, string> | undefined
  envToDelete: readonly string[] | undefined
  cwd: string | undefined
  connectionId: string | undefined
  preAdoptedStablePane: boolean
  attachOnlyView?: boolean
  isWsl: boolean
  wslDistro: string | undefined
  wslBackgroundRead?: boolean
}

export type StepAgentLaunchVerificationResult = {
  command: string
  launchCommand?: string
  agentCommand?: string
}

function mergeLaunchEnv(
  base: NodeJS.ProcessEnv,
  spawnEnv: Record<string, string> | undefined,
  envToDelete: readonly string[] | undefined
): NodeJS.ProcessEnv {
  const overrides: Record<string, string> = {}
  for (const [key, value] of Object.entries(spawnEnv ?? {})) {
    if (value !== undefined) {
      overrides[key] = value
    }
  }
  const merged = mergeEnvAssignments(base, overrides, process.platform)
  if (!envToDelete?.length) {
    return merged
  }
  const caseInsensitive = process.platform === 'win32'
  const deleted = new Set(envToDelete.map((key) => (caseInsensitive ? key.toLowerCase() : key)))
  for (const key of Object.keys(merged)) {
    if (deleted.has(caseInsensitive ? key.toLowerCase() : key)) {
      delete merged[key]
    }
  }
  return merged
}

export async function verifyStepAgentLaunch(
  input: StepAgentLaunchVerificationInput
): Promise<StepAgentLaunchVerificationResult | null> {
  if (
    !input.agent ||
    !getAgentExecutableStaticIdentity(input.agent) ||
    !input.providerCommand?.trim() ||
    input.preAdoptedStablePane ||
    input.attachOnlyView === true ||
    input.connectionId
  ) {
    return null
  }
  const env = mergeLaunchEnv(process.env, input.spawnEnv, input.envToDelete)
  const resolved = await canonicalizeAgentLaunchExecutable({
    agent: input.agent,
    command: input.providerCommand,
    ...(input.launchCommand !== undefined ? { launchCommand: input.launchCommand } : {}),
    ...(input.agentCommand !== undefined ? { agentCommand: input.agentCommand } : {}),
    ...(input.configuredAgentCommand !== undefined
      ? { configuredAgentCommand: input.configuredAgentCommand }
      : {}),
    platform: input.isWsl ? 'linux' : process.platform,
    shell: input.shell,
    env,
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    ...(input.isWsl
      ? {
          wsl: {
            ...(input.wslDistro !== undefined ? { distro: input.wslDistro } : {}),
            backgroundRead: input.wslBackgroundRead === true
          }
        }
      : {})
  })
  return {
    command: resolved.command,
    ...(resolved.launchCommand !== undefined ? { launchCommand: resolved.launchCommand } : {}),
    ...(resolved.agentCommand !== undefined ? { agentCommand: resolved.agentCommand } : {})
  }
}
