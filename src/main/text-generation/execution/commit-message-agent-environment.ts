import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { applyClaudeLaunchPreparation } from '../../claude-accounts/runtime-auth/environment'
import { readShellStartupEnvVar } from '../../pty/shell-startup/shell-startup-env'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  textGenerationFailure,
  type TextGenerationFailureFields
} from '../../../shared/text-generation/text-generation-failure-copy'
import {
  processEnvWithoutAgentSession,
  stripInheritedAgentSessionEnv
} from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  deleteEnvironmentVariable,
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'

export type CommitMessageAgentEnvironmentResolvers = {
  prepareForCodexLaunch?: (
    target?: CommitMessageAgentRuntimeTarget
  ) => string | null | Promise<string | null>
  prepareForClaudeLaunch?: (
    target?: CommitMessageAgentRuntimeTarget
  ) => Promise<ClaudeRuntimeAuthPreparation>
  /** The login-shell base env chats start from; a host-only source, never used for WSL. */
  resolveBaseEnvironment?: () => Promise<Record<string, string>>
}

export type CommitMessageAgentRuntimeTarget = {
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

function cloneProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(processEnvWithoutAgentSession())) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  inheritWindowsDiscoveryPath(process.env, env)
  return env
}

// Pin a managed CODEX_HOME or strip only an Orca-marked inherited overlay; always scrub stale ORCA_CODEX_HOME.
export function applyCodexHomeOverride(
  base: Readonly<Record<string, string>>,
  codexHome: string | null | undefined,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  let env: Record<string, string>
  if (codexHome) {
    env = overlayEnvironmentVariables(base, { CODEX_HOME: codexHome }, platform)
  } else {
    env = { ...base }
    const marker = readEnvironmentVariable(env, 'ORCA_CODEX_HOME', platform)
    if (marker) {
      for (const key of Object.keys(env)) {
        if (
          (platform === 'win32' ? key.toUpperCase() === 'CODEX_HOME' : key === 'CODEX_HOME') &&
          env[key] === marker
        ) {
          delete env[key]
        }
      }
    }
  }
  deleteEnvironmentVariable(env, 'ORCA_CODEX_HOME', platform)
  inheritWindowsDiscoveryPath(base, env, platform)
  return env
}

function readInheritedOrShellEnvVar(
  name: string,
  sourceName: string | undefined,
  base: Record<string, string> | undefined
): string | undefined {
  // Prefer saved overlay source, then chat login-shell base, over inherited Orca values.
  return (
    (sourceName ? process.env[sourceName] : undefined) ??
    base?.[name] ??
    process.env[name] ??
    readShellStartupEnvVar(name, process.env.HOME, process.env.SHELL)
  )
}

function prepareShellConfigDirEnv(
  agentId: string,
  base: Record<string, string> | undefined
): { ok: true; env?: NodeJS.ProcessEnv } | null {
  const configVar =
    agentId === 'opencode' || agentId === 'opencode2'
      ? 'OPENCODE_CONFIG_DIR'
      : agentId === 'pi' || agentId === 'omp'
        ? 'PI_CODING_AGENT_DIR'
        : agentId === 'grok'
          ? 'GROK_HOME'
          : null
  if (!configVar) {
    return null
  }
  // Pi/OMP share a binary config var but need distinct source shadows or nested legacy overlays restore the wrong agent directory.
  const sourceVar =
    agentId === 'opencode' || agentId === 'opencode2'
      ? 'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
      : agentId === 'pi'
        ? 'ORCA_PI_SOURCE_AGENT_DIR'
        : agentId === 'omp'
          ? 'ORCA_OMP_SOURCE_AGENT_DIR'
          : undefined

  const value = readInheritedOrShellEnvVar(configVar, sourceVar, base)
  if (!value) {
    return base ? { ok: true, env: base } : { ok: true }
  }

  // Recover GUI-missing auth/config exports while preferring original sources over nested PTY overlays.
  const source = base ?? cloneProcessEnv()
  const env = { ...source, [configVar]: value }
  inheritWindowsDiscoveryPath(source, env)
  return { ok: true, env }
}

async function resolveHostBaseEnv(
  resolvers: CommitMessageAgentEnvironmentResolvers | undefined
): Promise<Record<string, string> | undefined> {
  if (!resolvers?.resolveBaseEnvironment) {
    return undefined
  }
  try {
    const resolved = await resolvers.resolveBaseEnvironment()
    const env = { ...resolved }
    inheritWindowsDiscoveryPath(resolved, env)
    return env
  } catch (error) {
    console.error('[commit-message] Failed to resolve the login-shell environment:', error)
    return undefined
  }
}

/** No target means a host-binary spawn; resolvers must not fall back to the WSL account policy. */
export async function prepareLocalCommitMessageAgentEnv(
  agentId: string,
  resolvers: CommitMessageAgentEnvironmentResolvers | undefined,
  spawnTarget?: CommitMessageAgentRuntimeTarget
): Promise<{ ok: true; env?: NodeJS.ProcessEnv } | ({ ok: false } & TextGenerationFailureFields)> {
  const target: CommitMessageAgentRuntimeTarget = spawnTarget ?? { runtime: 'host' }
  // Host agents need shell proxies/tokens; WSL resolves them in the guest.
  const hostBase = target.runtime === 'wsl' ? undefined : await resolveHostBaseEnv(resolvers)
  // Shell-config agents short-circuit below; never put a Codex/Claude-style resolver agent on this path.
  const shellConfigEnv =
    target.runtime === 'wsl' ? null : prepareShellConfigDirEnv(agentId, hostBase)
  if (shellConfigEnv) {
    return shellConfigEnv
  }
  if (!resolvers && agentId !== 'claude') {
    return { ok: true }
  }
  const base = hostBase ?? cloneProcessEnv()
  stripInheritedAgentSessionEnv(base)
  if (!resolvers) {
    return { ok: true, env: base }
  }

  try {
    if (agentId === 'codex' && resolvers.prepareForCodexLaunch) {
      const codexHomePath = await resolvers.prepareForCodexLaunch(target)
      const wslCodexHome = codexHomePath ? parseWslUncPath(codexHomePath) : null
      if (target.runtime === 'wsl') {
        const codexHomeForTarget = wslCodexHome?.linuxPath ?? null
        // Fallback still strips Orca overlays so system-default WSL cannot inherit managed CODEX_HOME.
        return { ok: true, env: applyCodexHomeOverride(base, codexHomeForTarget) }
      }
      if (codexHomePath && wslCodexHome) {
        // Host-binary generation cannot use a guest managed home without wsl.exe routing.
        return hostBase ? { ok: true, env: hostBase } : { ok: true }
      }
      return { ok: true, env: applyCodexHomeOverride(base, codexHomePath) }
    }

    if (agentId === 'claude' && resolvers.prepareForClaudeLaunch) {
      const preparation = await resolvers.prepareForClaudeLaunch(target)
      const env = { ...base }
      inheritWindowsDiscoveryPath(base, env)
      applyClaudeLaunchPreparation(env, preparation)
      return { ok: true, env }
    }
  } catch (error) {
    console.error('[commit-message] Failed to prepare agent environment:', error)
    return { ok: false, ...textGenerationFailure('agentAccountPrepareFailed') }
  }

  return hostBase || agentId === 'claude' ? { ok: true, env: base } : { ok: true }
}
