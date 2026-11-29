import type { LanguageServerCommand } from './language-server-registry'
import {
  resolveJavaLombokAgent,
  withLombokAgentArg,
  type RejectedLombokJar
} from './java-lombok-agent'
import { formatStartupFailureReason } from './lsp-startup-failure'

export type SessionLaunchPlan = {
  server: LanguageServerCommand
  fallbackServer?: LanguageServerCommand
  lombokJarPath?: string
}

export type LombokSessionState = {
  missingByWorktree: Set<string>
  rejectedByWorktree: Set<string>
  failedAgents: Set<string>
}

export function createLombokSessionState(): LombokSessionState {
  return {
    missingByWorktree: new Set<string>(),
    rejectedByWorktree: new Set<string>(),
    failedAgents: new Set<string>()
  }
}

export function clearLombokSessionState(state: LombokSessionState): void {
  state.missingByWorktree.clear()
  state.rejectedByWorktree.clear()
  state.failedAgents.clear()
}

function failedAgentKey(command: string, jarPath: string): string {
  return `${command}\0${jarPath}`
}

export function rememberFailedLombokAgent(
  state: LombokSessionState,
  command: string,
  jarPath: string
): void {
  state.failedAgents.add(failedAgentKey(command, jarPath))
}

export function clearFailedLombokAgents(state: LombokSessionState, command: string): void {
  const prefix = `${command}\0`
  for (const key of state.failedAgents) {
    if (key.startsWith(prefix)) {
      state.failedAgents.delete(key)
    }
  }
}

function describeRejectedJar(rejected: RejectedLombokJar): string {
  const why =
    rejected.reason === 'sha256-mismatch'
      ? `SHA-256 ${rejected.sha256 ?? 'unknown'} does not match the official Lombok ${rejected.version} jar`
      : `version ${rejected.version} is not in the official Lombok SHA-256 allowlist`
  return `${rejected.jarPath} (${why})`
}

export async function resolveSessionLaunchPlan(
  baseCommand: LanguageServerCommand,
  args: { languageId: string; worktreePath: string },
  state: LombokSessionState
): Promise<SessionLaunchPlan> {
  if (args.languageId !== 'java') {
    return { server: baseCommand }
  }
  const lombok = await resolveJavaLombokAgent(args.worktreePath)
  if (lombok.jarPath) {
    state.missingByWorktree.delete(args.worktreePath)
    if (state.failedAgents.has(failedAgentKey(baseCommand.command, lombok.jarPath))) {
      return { server: baseCommand }
    }
    if (lombok.rejectedJars.length > 0 && !state.rejectedByWorktree.has(args.worktreePath)) {
      state.rejectedByWorktree.add(args.worktreePath)
      const details = lombok.rejectedJars.map(describeRejectedJar).join('; ')
      console.warn(
        `[lsp:java] Ignored unverified Lombok jar(s) for ${args.worktreePath}: ${details}. Using verified Lombok ${lombok.version} (${lombok.jarPath}).`
      )
    }
    return {
      server: {
        ...baseCommand,
        args: withLombokAgentArg(baseCommand.args, lombok.jarPath)
      },
      fallbackServer: baseCommand,
      lombokJarPath: lombok.jarPath
    }
  }
  if (lombok.detected && !state.missingByWorktree.has(args.worktreePath)) {
    state.missingByWorktree.add(args.worktreePath)
    if (lombok.rejectedJars.length > 0) {
      state.rejectedByWorktree.add(args.worktreePath)
      const details = lombok.rejectedJars.map(describeRejectedJar).join('; ')
      console.warn(
        `[lsp:java] Ignored unverified Lombok jar(s) for ${args.worktreePath}: ${details}; starting jdtls without the Lombok agent.`
      )
    } else {
      console.warn(
        `[lsp:java] Lombok detected in ${args.worktreePath}, but no lombok jar was found in the local Maven/Gradle cache; generated members will not resolve until the project is built and the Java language server restarts.`
      )
    }
  }
  return { server: baseCommand }
}

export function logLombokStartupFallback(
  lombokJarPath: string,
  worktreePath: string,
  command: string,
  error: unknown
): void {
  console.warn(
    `[lsp:java] jdtls failed to start with Lombok agent (${lombokJarPath}) in ${worktreePath} (${formatStartupFailureReason(command, error)}); retrying without Lombok agent.`
  )
}
