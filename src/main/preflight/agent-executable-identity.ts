import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  getAgentExecutableStaticIdentity,
  parseAgentIdentityOverrideCommand,
  resolveWrapperProbePrefixArgs,
  type AgentIdentityHomeExpansion
} from '#shared/agent-launch/catalog/agent-executable-identity'
import { getPreflightWslTarget, type PreflightRuntimeContext } from './preflight-runtime-target'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'
import {
  buildAsyncPreflightEnv,
  expandHomeCommand,
  resolveLocalExecutablePath
} from '../agent-executable/local-agent-executable-resolution'
import {
  _resetWslAgentExecutableIdentityCache,
  invalidateWslAgentExecutableIdentityCache,
  probeWslAgentExecutableIdentity
} from './wsl-agent-executable-identity'
import {
  _resetLocalExecutableStaticIdentityCache,
  invalidateLocalExecutableStaticIdentityCache,
  verifyLocalExecutableStaticIdentity
} from '../agent-executable/agent-executable-static-identity'

export type VerifyAgentExecutableTarget = {
  agent: TuiAgent
  /** Default command names found on the host when no explicit override is configured. */
  defaultCommands: readonly string[]
  /** Raw Settings → Agents command override if configured for this agent. */
  commandOverride?: string
  context?: PreflightRuntimeContext
}

async function probeLocalExecutable(
  agent: TuiAgent,
  executablePath: string,
  args: readonly string[],
  extraEnv?: Record<string, string>
): Promise<boolean> {
  const { env } = await buildAsyncPreflightEnv(extraEnv)
  return (
    (await verifyLocalExecutableStaticIdentity({
      agent,
      executablePath,
      wrapperPrefixArgs: args,
      env: env ?? process.env
    })) === true
  )
}

/** Verify a canonical launch invocation in the exact environment the PTY will spawn with. */
export async function verifyLocalAgentExecutableInvocation(input: {
  agent: TuiAgent
  executablePath: string
  /** Wrapper prefix arguments only; identity verification is read-only and never spawns the candidate. */
  args: readonly string[]
  env: NodeJS.ProcessEnv
  extraEnv?: Record<string, string>
  cwd?: string
}): Promise<boolean> {
  if (!getAgentExecutableStaticIdentity(input.agent)) {
    return true
  }
  return (
    (await verifyLocalExecutableStaticIdentity({
      agent: input.agent,
      executablePath: input.executablePath,
      wrapperPrefixArgs: input.args,
      env: input.env,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {})
    })) === true
  )
}

async function verifyInvocation(
  agent: TuiAgent,
  command: string,
  prefixArgs: readonly string[],
  extraEnv: Record<string, string> | undefined,
  wslTarget: WslPreflightTarget | null,
  homeExpansion?: AgentIdentityHomeExpansion
): Promise<boolean> {
  const wrapperPrefix = resolveWrapperProbePrefixArgs(command, prefixArgs)
  if (wslTarget) {
    const wrapperExpansion = homeExpansion
      ? {
          command: homeExpansion.command,
          args: homeExpansion.prefixArgs.slice(0, wrapperPrefix?.length ?? 0)
        }
      : undefined
    return probeWslAgentExecutableIdentity(
      agent,
      wslTarget,
      command,
      wrapperPrefix ?? [],
      extraEnv,
      wrapperExpansion
    )
  }
  const executablePath = await resolveLocalExecutablePath(
    homeExpansion?.command ? expandHomeCommand(command, process.platform) : command,
    extraEnv
  )
  if (!executablePath) {
    return false
  }
  const args = wrapperPrefix
    ? wrapperPrefix.map((arg, index) =>
        homeExpansion?.prefixArgs[index] ? expandHomeCommand(arg, process.platform) : arg
      )
    : []
  return probeLocalExecutable(agent, executablePath, args, extraEnv)
}

/** Verify an agent's selected executable before reporting it as installed. */
export async function verifyDetectedAgentExecutable(
  target: VerifyAgentExecutableTarget
): Promise<boolean> {
  if (!getAgentExecutableStaticIdentity(target.agent)) {
    return true
  }
  const wslTarget = getPreflightWslTarget(target.context)
  const platform: NodeJS.Platform = wslTarget ? 'linux' : process.platform

  if (target.commandOverride?.trim()) {
    const parsed = parseAgentIdentityOverrideCommand(target.commandOverride, platform)
    return parsed
      ? verifyInvocation(
          target.agent,
          parsed.command,
          parsed.prefixArgs,
          parsed.env,
          wslTarget,
          parsed.homeExpansion
        )
      : false
  }

  for (const command of target.defaultCommands) {
    if (await verifyInvocation(target.agent, command, [], undefined, wslTarget)) {
      return true
    }
  }
  return false
}

/** Drop cached identity verdicts on explicit refresh or WSL environment invalidation. */
export function invalidateAgentExecutableIdentityCache(wslDistro?: string | null): void {
  if (wslDistro === undefined) {
    invalidateLocalExecutableStaticIdentityCache()
  }
  invalidateWslAgentExecutableIdentityCache(wslDistro)
}

/** @internal - tests need an isolated identity cache between cases. */
export function _resetAgentExecutableIdentityCache(): void {
  _resetLocalExecutableStaticIdentityCache()
  _resetWslAgentExecutableIdentityCache()
}
