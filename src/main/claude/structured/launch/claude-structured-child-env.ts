import { withOrcaClaudeChatEntrypoint } from '../../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  assertStructuredAgentResolutionCurrent,
  resolutionSignal,
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommand,
  type StructuredAgentResolutionOperation
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
// What a structured Claude child's environment is built from, shared by its launch and the
// `--version` probe that runs the same binary.

import { withCliRuntimeOnPath } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { withCliRuntimeOnPathAsync } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import type { ClaudeStructuredAuthPolicy } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import type { ClaudeStructuredInvocation } from './claude-structured-launch-types'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import { withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { stripInheritedAgentSessionEnv } from '../../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath
} from '../../../pty/environment/windows-app-path'

function cloneDefinedEnv(env: NodeJS.ProcessEnv | Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      next[key] = value
    }
  }
  return next
}

export type ClaudeEnvDeps = {
  signal?: AbortSignal
  operation?: StructuredAgentResolutionOperation
  resolveCommand?: (options?: {
    pathEnv?: string | null
    homePath?: string
    signal?: AbortSignal
  }) => Promise<StructuredAgentCommand> | StructuredAgentCommand
  /** Refresh once after command lookup misses; absent disables retry. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Cwd used to resolve relative PATH entries; defaults to Orca's cwd. */
  resolveWorkingDirectory?: () => Promise<string> | string
  resolveEnv?: () =>
    | Promise<Record<string, string> | undefined>
    | Record<string, string>
    | undefined
  /** Inherited environment before auth policy; defaults to Orca's process environment. */
  resolveInheritedEnv?: () => Promise<Record<string, string>>
}

export type ClaudeChildEnvSources = StructuredAgentCommand & {
  overlay: Record<string, string> | undefined
  inheritedEnv: Record<string, string>
}

/** The home Claude itself resolves `~/` from, for the Arguments setting. */
export function claudeChildHomePath({
  inheritedEnv,
  overlay
}: Pick<ClaudeChildEnvSources, 'inheritedEnv' | 'overlay'>): string | undefined {
  const env = overlayEnvironmentVariables(inheritedEnv, overlay, process.platform)
  return readEnvironmentVariable(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME')
}

export function resolveClaudeChildEnvSources(deps: ClaudeEnvDeps): Promise<ClaudeChildEnvSources> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readClaudeChildEnvSources(deps),
    deps.refreshEnvironmentAfterMiss,
    {
      env: ({ inheritedEnv, overlay }) => {
        const effective = overlayEnvironmentVariables(inheritedEnv, overlay, process.platform)
        inheritWindowsDiscoveryPath(inheritedEnv, effective)
        return effective
      },
      cwd: deps.resolveWorkingDirectory,
      signal: resolutionSignal(deps.signal, deps.operation)
    },
    deps.operation
  )
}

async function readClaudeChildEnvSources(deps: ClaudeEnvDeps): Promise<ClaudeChildEnvSources> {
  const signal = resolutionSignal(deps.signal, deps.operation)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const configured = await waitForPromiseWithSignal(Promise.resolve(deps.resolveEnv?.()), signal)
  const overlay = configured
    ? overlayEnvironmentVariables({}, cloneDefinedEnv(configured), process.platform)
    : undefined
  assertStructuredAgentResolutionCurrent(deps.operation)
  const inheritedEnv = deps.resolveInheritedEnv
    ? await waitForPromiseWithSignal(deps.resolveInheritedEnv(), signal)
    : cloneDefinedEnv(process.env)
  assertStructuredAgentResolutionCurrent(deps.operation)
  signal?.throwIfAborted()
  const effectiveEnv = overlayEnvironmentVariables(inheritedEnv, overlay, process.platform)
  inheritWindowsDiscoveryPath(inheritedEnv, effectiveEnv)
  const options = {
    pathEnv:
      readWindowsDiscoveryPath(effectiveEnv) ?? effectiveEnv.PATH ?? effectiveEnv.Path ?? null,
    homePath: effectiveEnv.HOME ?? effectiveEnv.USERPROFILE,
    ...(signal ? { signal } : {})
  }
  const invocation = deps.resolveCommand
    ? await waitForPromiseWithSignal(Promise.resolve(deps.resolveCommand(options)), signal)
    : { command: await resolveClaudeCommandAsync(options), prefixArgs: [] }
  return { ...invocation, overlay: overlay ? cloneDefinedEnv(overlay) : undefined, inheritedEnv }
}

// Merge onto the shell environment to retain PATH and ambient Anthropic auth.
export function claudeChildEnv(
  sources: ClaudeChildEnvSources,
  decorateEnv: (env: Record<string, string>) => Record<string, string> = (env) => env,
  /** False when the session's seal pairs the CLI runtime itself, behind this app's CLI. */
  { runtimeOnPath = true }: { runtimeOnPath?: boolean } = {}
): Record<string, string> {
  const inherited = withoutInheritedClaudeConfigDir(sources.inheritedEnv, process.platform)
  stripInheritedAgentSessionEnv(inherited)
  const env = decorateEnv(overlayEnvironmentVariables(inherited, sources.overlay, process.platform))
  return runtimeOnPath
    ? withCliRuntimeOnPath(sources.command, env, { platform: process.platform })
    : env
}

/** Async counterpart to claudeChildEnv, keeping runtime PATH pairing off the main thread. */
export async function claudeChildEnvAsync(
  sources: ClaudeChildEnvSources,
  decorateEnv: (env: Record<string, string>) => Record<string, string> = (env) => env,
  { runtimeOnPath = true, signal }: { runtimeOnPath?: boolean; signal?: AbortSignal } = {}
): Promise<Record<string, string>> {
  const inherited = withoutInheritedClaudeConfigDir(sources.inheritedEnv, process.platform)
  stripInheritedAgentSessionEnv(inherited)
  const env = decorateEnv(overlayEnvironmentVariables(inherited, sources.overlay, process.platform))
  return runtimeOnPath
    ? withCliRuntimeOnPathAsync(sources.command, env, {
        platform: process.platform,
        ...(signal ? { signal } : {})
      })
    : env
}

/** Keeps runtime PATH pairing off the main thread. */
export async function claudeProbeEnvAsync(
  sources: ClaudeChildEnvSources
): Promise<Record<string, string>> {
  return withOrcaClaudeChatEntrypoint(
    applyClaudeEnvPatch(
      await claudeChildEnvAsync(sources),
      {},
      { stripAuthEnv: true, platform: process.platform }
    ),
    process.platform
  )
}

/** Share binary/env resolution with catalog probes; inherited env drift heals on refresh. */
export async function resolveClaudeStructuredInvocation(
  deps: ClaudeEnvDeps & {
    resolveAuthPolicy: () => ClaudeStructuredAuthPolicy | Promise<ClaudeStructuredAuthPolicy>
  },
  decorateEnv: (env: Record<string, string>) => Record<string, string> = (env) => env,
  /** Already resolved by a caller that needed them earlier; read again otherwise. */
  resolvedSources?: ClaudeChildEnvSources,
  options?: Parameters<typeof claudeChildEnvAsync>[2]
): Promise<ClaudeStructuredInvocation> {
  const sources = resolvedSources ?? (await resolveClaudeChildEnvSources(deps))
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  const auth = await deps.resolveAuthPolicy()
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  // Preserve proxy credentials alongside ANTHROPIC_BASE_URL for every account.
  const env = await claudeChildEnvAsync(sources, decorateEnv, options)
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  return { command: sources.command, prefixArgs: sources.prefixArgs, env, account: auth.account }
}
