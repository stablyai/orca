import { agentCopyBase } from '#shared/agent-launch/catalog/agent-copy-id'
import { sameAgentIdentity } from '#shared/agent-status/title/agent-title-owner'
import { withoutInheritedClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { isAbsolute } from 'node:path'

/** WSL uses its guest's paths and must never expand a tilde against the Windows home. */
export function absoluteClaudeFolder(folder: string, isWsl: boolean): boolean {
  return isWsl ? folder.startsWith('/') : isAbsolute(folder)
}

function configuredFolder(configured: Readonly<Record<string, string>>, isWsl: boolean) {
  const folder = readEnvironmentVariable(configured, 'CLAUDE_CONFIG_DIR')?.trim()
  if (!folder) {
    return undefined
  }
  const expanded = isWsl ? folder : expandHomePrefix(folder)
  return absoluteClaudeFolder(expanded, isWsl) ? expanded : undefined
}

export function isClaudeCopy(id: string | undefined): boolean {
  const base = id && agentCopyBase(id)
  return !!base && sameAgentIdentity(base, 'claude')
}

/** A relative folder would put login files inside the project, even with no managed profile. */
export function safeClaudeCopyEnv(
  env: Record<string, string>,
  isWsl = false
): Record<string, string> {
  return readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR') !== undefined &&
    !configuredFolder(env, isWsl)
    ? withoutInheritedClaudeConfigDir(env)
    : env
}

/** Only explicit copy settings opt out. A host overlay can itself contain the managed folder. */
export function claudeCopyAccountEnv(
  configured: Readonly<Record<string, string>> | undefined,
  env: Record<string, string> | undefined,
  isWsl = false
): Record<string, string> | undefined {
  if (!configured) {
    return undefined
  }
  const dir = configuredFolder(configured, isWsl)
  const token = readEnvironmentVariable(configured, 'CLAUDE_CODE_OAUTH_TOKEN')
  if (!dir && !token?.trim()) {
    return undefined
  }
  // The shell function re-reads the pointer and removes OAuth even after a host has prepared the PTY.
  const own = overlayEnvironmentVariables(
    env ?? {},
    {
      ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}),
      ...(token?.trim() ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {})
    },
    process.platform
  )
  for (const key of Object.keys(own)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key
    if (
      name === CLAUDE_PROFILE_POINTER_ENV ||
      name === CLAUDE_INJECTED_CONFIG_DIR_ENV ||
      name === CLAUDE_USER_CONFIG_DIR_ENV ||
      (!dir && name === 'CLAUDE_CONFIG_DIR')
    ) {
      delete own[key]
    }
  }
  return own
}
