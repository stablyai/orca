import { getAgentExecutableStaticIdentity } from '#shared/agent-launch/catalog/agent-executable-identity'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { withPowerShellCallOperator } from '#shared/agent-launch/startup/powershell-call-operator'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { verifyLocalAgentExecutableInvocation } from './agent-executable-identity'
import {
  configuredInvocationHead,
  locateInvocationHead,
  parseInvocation,
  readPrefixEnvAssignments,
  resolveInvocationCwd,
  type ParsedInvocation
} from './agent-launch-command-head'
import { buildInvocationHeadPlan } from './agent-launch-invocation-plan'
import { resolveInvocationHeadPaths } from './agent-launch-invocation-paths'
import { refuseStepLaunch } from './agent-launch-refusal'
import { resolveWslInvocationHeadPaths, type WslAgentLaunchTarget } from './agent-launch-wsl-paths'

export type AgentLaunchExecutableInput = {
  agent: TuiAgent
  command: string
  /** Effective launch command metadata when it differs from the provider command. */
  launchCommand?: string
  agentCommand?: string
  platform: NodeJS.Platform
  shell: AgentStartupShell
  env: NodeJS.ProcessEnv
  cwd?: string
  wsl?: WslAgentLaunchTarget
}

export type AgentLaunchExecutableResult = {
  command: string
  launchCommand?: string
  agentCommand?: string
}

function rewriteInvocation(
  command: string,
  invocation: ParsedInvocation,
  shell: AgentStartupShell,
  rolePaths: ReadonlyMap<number, string>
): string {
  let inner = invocation.inner
  const replacements = [...rolePaths.entries()]
    .map(([relativeIndex, absolutePath]) => {
      const tokenIndex = invocation.programIndex + relativeIndex
      const span = invocation.spans[tokenIndex]
      return {
        start: span.start,
        end: span.end,
        value: quoteStartupArg(absolutePath, shell)
      }
    })
    .sort((left, right) => right.start - left.start)
  for (const replacement of replacements) {
    inner = `${inner.slice(0, replacement.start)}${replacement.value}${inner.slice(replacement.end)}`
  }
  const effectfulInner = withPowerShellCallOperator(inner, shell)
  return `${command.slice(0, invocation.sliceStart)}${effectfulInner}${command.slice(invocation.sliceEnd)}`
}

function rewriteRelatedCommand(
  command: string,
  shell: AgentStartupShell,
  agent: TuiAgent,
  configured: ReturnType<typeof configuredInvocationHead>,
  rolePaths: ReadonlyMap<number, string>,
  platform: NodeJS.Platform
): string {
  const invocation = parseInvocation(command, shell, { platform, configured })
  locateInvocationHead(invocation, shell, agent, configured)
  return rewriteInvocation(command, invocation, shell, rolePaths)
}

/** Canonicalize an identity-probed agent launch to verified absolute executable paths before spawn. */
export async function canonicalizeAgentLaunchExecutable(
  input: AgentLaunchExecutableInput
): Promise<AgentLaunchExecutableResult> {
  const unchanged = (): AgentLaunchExecutableResult => ({
    command: input.command,
    ...(input.launchCommand !== undefined ? { launchCommand: input.launchCommand } : {}),
    ...(input.agentCommand !== undefined ? { agentCommand: input.agentCommand } : {})
  })
  if (!getAgentExecutableStaticIdentity(input.agent) || !input.command.trim()) {
    return unchanged()
  }
  const platform: NodeJS.Platform = input.wsl ? 'linux' : input.platform
  const configured = configuredInvocationHead(input.agent, input.agentCommand, platform)
  const invocation = parseInvocation(input.command, input.shell, { platform, configured })
  const located = locateInvocationHead(invocation, input.shell, input.agent, configured)
  const setupEnv = readPrefixEnvAssignments(input.command, invocation.sliceStart, input.shell)
  const plan = buildInvocationHeadPlan({ located, configured, setupEnv, platform })
  let rolePaths: Map<number, string>

  if (input.wsl) {
    rolePaths = await resolveWslInvocationHeadPaths({
      agent: input.agent,
      plan,
      setupEnv,
      configuredEnv: configured.env ?? {},
      setupDirs: invocation.setupDirs,
      cwd: input.cwd,
      target: input.wsl
    })
  } else {
    const cwd = resolveInvocationCwd(invocation.setupDirs, input.cwd)
    const resolved = await resolveInvocationHeadPaths({
      plan,
      located,
      configured,
      setupEnv,
      platform,
      spawnEnv: input.env,
      cwd
    })
    const verified = await verifyLocalAgentExecutableInvocation({
      agent: input.agent,
      executablePath: resolved.verificationPaths.get(0)!,
      args: resolved.verificationWrapperPrefix,
      env: resolved.probeEnv,
      ...(resolved.explicitEnv ? { extraEnv: resolved.explicitEnv } : {}),
      ...(cwd ? { cwd } : {})
    })
    if (!verified) {
      refuseStepLaunch('the resolved executable failed Step Code identity verification')
    }
    rolePaths = resolved.rolePaths
  }

  const command = rewriteInvocation(input.command, invocation, input.shell, rolePaths)
  let agentCommand: string | undefined = input.agentCommand
  if (configured.hasAgentCommand && input.agentCommand !== undefined) {
    agentCommand = rewriteRelatedCommand(
      input.agentCommand,
      input.shell,
      input.agent,
      configured,
      rolePaths,
      platform
    )
  }
  let launchCommand = input.launchCommand
  if (input.launchCommand !== undefined) {
    launchCommand =
      input.launchCommand === input.command
        ? command
        : rewriteRelatedCommand(
            input.launchCommand,
            input.shell,
            input.agent,
            configured,
            rolePaths,
            platform
          )
  }
  return {
    command,
    ...(launchCommand !== undefined ? { launchCommand } : {}),
    ...(agentCommand !== undefined ? { agentCommand } : {})
  }
}
