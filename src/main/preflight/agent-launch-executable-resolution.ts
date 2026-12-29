import path from 'node:path'
import {
  getAgentExecutableStaticIdentity,
  isShellBinary,
  type StepScriptTarget
} from '#shared/agent-launch/catalog/agent-executable-identity'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { withPowerShellCallOperator } from '#shared/agent-launch/startup/powershell-call-operator'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { readDependencyFileStamp } from '../agent-executable/local-agent-executable-resolution'
import { verifyLocalAgentExecutableInvocation } from './agent-executable-identity'
import {
  configuredInvocationHead,
  locateInvocationHead,
  parseInvocation,
  readPrefixEnvAssignments,
  resolveInvocationCwd,
  type ParsedInvocation
} from './agent-launch-command-head'
import {
  buildInvocationHeadPlan,
  tokenSpecAt,
  type InvocationHeadPlan
} from './agent-launch-invocation-plan'
import { resolveInvocationHeadPaths } from './agent-launch-invocation-paths'
import { refuseStepLaunch } from './agent-launch-refusal'
import { resolveWslInvocationHeadPaths, type WslAgentLaunchTarget } from './agent-launch-wsl-paths'

export type AgentLaunchExecutableInput = {
  agent: TuiAgent
  command: string
  /** Effective launch command metadata when it differs from the provider command. */
  launchCommand?: string
  agentCommand?: string
  stepScriptTarget?: StepScriptTarget
  /** Current configured command used to re-resolve a recorded pinned head whose target disappeared. */
  configuredAgentCommand?: string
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
  stepScriptTarget?: StepScriptTarget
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

async function recordedHeadTargetMissing(
  plan: InvocationHeadPlan,
  platform: NodeJS.Platform
): Promise<boolean> {
  const api = platform === 'win32' ? path.win32 : path.posix
  for (const token of [plan.outer.token, plan.inner?.spec.token, plan.script?.spec.token]) {
    if (!token || !api.isAbsolute(token)) {
      continue
    }
    const stamp = await readDependencyFileStamp(token)
    if (stamp?.kind === 'missing') {
      return true
    }
  }
  return false
}

const POSIX_ENV_ASSIGNMENT_TOKEN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/

function quoteInvocationHeadToken(token: string, shell: AgentStartupShell): string {
  if (shell === 'posix') {
    const assignment = POSIX_ENV_ASSIGNMENT_TOKEN_RE.exec(token)
    if (assignment) {
      return `${assignment[1]}=${quoteStartupArg(assignment[2], shell)}`
    }
  }
  return quoteStartupArg(token, shell)
}

function configuredEnvAssignmentTokens(
  command: string,
  invocation: ParsedInvocation,
  shell: AgentStartupShell,
  env: Readonly<Record<string, string>> | undefined
): string[] {
  if (!env) {
    return []
  }
  const existing = readPrefixEnvAssignments(command, invocation.sliceStart, shell)
  return Object.entries(env)
    .filter(([key, value]) => existing[key] !== value)
    .map(([key, value]) => `${key}=${value}`)
}

function replaceInvocationHeadTokens(
  command: string,
  shell: AgentStartupShell,
  platform: NodeJS.Platform,
  agent: TuiAgent,
  configured: ReturnType<typeof configuredInvocationHead>,
  quotedTokens: readonly string[],
  env?: Readonly<Record<string, string>>
): string {
  const invocation = parseInvocation(command, shell, { platform, configured })
  const located = locateInvocationHead(invocation, shell, agent, configured)
  const startIndex = invocation.programIndex
  const endIndex = startIndex + located.headTokenCount - 1
  const startSpan = invocation.spans[startIndex]
  const endSpan = invocation.spans[endIndex]
  if (!startSpan || !endSpan) {
    refuseStepLaunch('launch command executable syntax is unsupported')
  }
  const assignments = configuredEnvAssignmentTokens(command, invocation, shell, env).map((token) =>
    quoteInvocationHeadToken(token, shell)
  )
  const replacement = [...assignments, ...quotedTokens].join(' ')
  const inner = `${invocation.inner.slice(0, startSpan.start)}${replacement}${invocation.inner.slice(endSpan.end)}`
  return `${command.slice(0, invocation.sliceStart)}${withPowerShellCallOperator(inner, shell)}${command.slice(invocation.sliceEnd)}`
}

async function recoverMissingRecordedHead(
  input: AgentLaunchExecutableInput,
  platform: NodeJS.Platform,
  configured: ReturnType<typeof configuredInvocationHead>
): Promise<AgentLaunchExecutableResult | null> {
  const configuredHead = configuredInvocationHead(
    input.agent,
    input.configuredAgentCommand?.trim() || undefined,
    platform,
    input.shell
  )
  const { invocation } = configuredHead
  const quotedTokens = [configuredHead.command, ...(configuredHead.wrapperPrefix ?? [])].map(
    (token, index) => {
      if (
        invocation &&
        tokenSpecAt(invocation, invocation.programIndex + index, platform).expandHome
      ) {
        // Leave only the original home prefix expandable on the execution host.
        return token.slice(0, 2) + quoteStartupArg(token.slice(2), input.shell)
      }
      return quoteInvocationHeadToken(token, input.shell)
    }
  )
  let command: string
  let launchCommand: string | undefined
  let agentCommand: string | undefined
  try {
    const rewrite = (value: string): string =>
      replaceInvocationHeadTokens(
        value,
        input.shell,
        platform,
        input.agent,
        configured,
        quotedTokens,
        configuredHead.env
      )
    command = rewrite(input.command)
    launchCommand =
      input.launchCommand === undefined
        ? undefined
        : input.launchCommand === input.command
          ? command
          : rewrite(input.launchCommand)
    agentCommand = input.agentCommand === undefined ? undefined : rewrite(input.agentCommand)
  } catch {
    return null
  }
  if (
    command === input.command &&
    launchCommand === input.launchCommand &&
    agentCommand === input.agentCommand
  ) {
    return null
  }
  return await canonicalizeAgentLaunchExecutableInternal(
    {
      ...input,
      stepScriptTarget: undefined,
      command,
      ...(launchCommand !== undefined ? { launchCommand } : {}),
      ...(agentCommand !== undefined ? { agentCommand } : {})
    },
    false
  )
}

/** Canonicalize an identity-probed agent launch to verified absolute executable paths before spawn. */
export function canonicalizeAgentLaunchExecutable(
  input: AgentLaunchExecutableInput
): Promise<AgentLaunchExecutableResult> {
  return canonicalizeAgentLaunchExecutableInternal(input, true)
}

async function canonicalizeAgentLaunchExecutableInternal(
  input: AgentLaunchExecutableInput,
  allowRecordedHeadFallback: boolean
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
  const configured = configuredInvocationHead(
    input.agent,
    input.agentCommand,
    platform,
    input.shell,
    input.stepScriptTarget
  )
  const invocation = parseInvocation(input.command, input.shell, { platform, configured })
  const located = locateInvocationHead(invocation, input.shell, input.agent, configured)
  const setupEnv = readPrefixEnvAssignments(input.command, invocation.sliceStart, input.shell)
  const plan = buildInvocationHeadPlan({ located, configured, setupEnv, platform })
  if (
    allowRecordedHeadFallback &&
    !input.wsl &&
    (await recordedHeadTargetMissing(plan, platform))
  ) {
    const recovered = await recoverMissingRecordedHead(input, platform, configured)
    if (recovered) {
      return recovered
    }
  }
  let rolePaths: Map<number, string>

  if (input.wsl) {
    const resolution = await resolveWslInvocationHeadPaths({
      agent: input.agent,
      plan,
      setupEnv,
      configuredEnv: configured.env ?? {},
      setupDirs: invocation.setupDirs,
      cwd: input.cwd,
      target: input.wsl
    })
    if (resolution.kind === 'missing') {
      if (allowRecordedHeadFallback) {
        const recovered = await recoverMissingRecordedHead(input, platform, configured)
        if (recovered) {
          return recovered
        }
      }
      refuseStepLaunch('the WSL executable failed Step Code identity verification')
    }
    rolePaths = resolution.rolePaths
  } else {
    const cwd = resolveInvocationCwd(invocation.setupDirs, input.cwd)
    const resolved = await resolveInvocationHeadPaths({
      plan,
      configured,
      setupEnv,
      platform,
      spawnEnv: input.env,
      cwd
    })
    const verified = await verifyLocalAgentExecutableInvocation({
      agent: input.agent,
      executablePath: resolved.verificationPath,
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

  const stepScriptTarget = plan.script
    ? {
        runtime: plan.script.runtime,
        executablePath: rolePaths.get(plan.inner?.relativeIndex ?? 0)!,
        scriptPath: rolePaths.get(plan.script.relativeIndex)!
      }
    : undefined
  if (stepScriptTarget && isShellBinary(stepScriptTarget.executablePath)) {
    refuseStepLaunch('resolved executable wrapper points to a shell')
  }
  if (
    input.stepScriptTarget &&
    (stepScriptTarget?.executablePath !== input.stepScriptTarget.executablePath ||
      stepScriptTarget?.scriptPath !== input.stepScriptTarget.scriptPath)
  ) {
    refuseStepLaunch('recorded wrapper target no longer matches the launch command')
  }
  const command = rewriteInvocation(input.command, invocation, input.shell, rolePaths)
  let agentCommand: string | undefined = input.agentCommand
  if (configured.invocation && input.agentCommand !== undefined) {
    agentCommand = rewriteInvocation(
      input.agentCommand,
      configured.invocation,
      input.shell,
      rolePaths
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
    ...(agentCommand !== undefined ? { agentCommand } : {}),
    ...(stepScriptTarget ? { stepScriptTarget } : {})
  }
}
