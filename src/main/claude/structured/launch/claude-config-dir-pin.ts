import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'

// Strip inherited account pins so only the session record selects the Keychain identity.
export function withoutInheritedClaudeConfigDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (
      value !== undefined &&
      (platform === 'win32' ? key.toUpperCase() : key) !== 'CLAUDE_CONFIG_DIR'
    ) {
      next[key] = value
    }
  }
  return next
}

/** Point `env` back at the user's own default folder: their shell's spelling of it, or no pin. */
export function resetClaudeConfigDirEnv(
  env: Record<string, string>,
  userConfigDir: string | undefined,
  platform: NodeJS.Platform = process.platform
): void {
  for (const key of Object.keys(env)) {
    if ((platform === 'win32' ? key.toUpperCase() : key) === 'CLAUDE_CONFIG_DIR') {
      delete env[key]
    }
  }
  if (userConfigDir) {
    // The child resolves a relative folder against the chat's cwd, the router against Orca's.
    env.CLAUDE_CONFIG_DIR = isAbsolute(userConfigDir) ? userConfigDir : resolve(userConfigDir)
  }
}

export function defaultClaudeConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  return (
    readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', platform)?.trim() ||
    join(homedir(), '.claude')
  )
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const left = resolve(a)
  const right = resolve(b)
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

// Pin only nondefault homes: even an explicit default changes the CLI's Keychain identity.
// Preserve the trimmed path's spelling; normalization is only for comparison.
export function claudeConfigDirEnvPatch(
  accountHome: string,
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}
): { CLAUDE_CONFIG_DIR?: string } {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const resolved = accountHome.trim()
  if (!resolved || samePath(resolved, defaultClaudeConfigDir(env, platform), platform)) {
    return {}
  }
  return { CLAUDE_CONFIG_DIR: resolved }
}

/** Pin `accountHome` onto `env`, replacing any differently cased alias on Windows. */
export function withClaudeConfigDirEnv(
  env: Readonly<Record<string, string>> | undefined,
  accountHome: string,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const { CLAUDE_CONFIG_DIR } = claudeConfigDirEnvPatch(accountHome, { env, platform })
  return CLAUDE_CONFIG_DIR
    ? overlayEnvironmentVariables(env ?? {}, { CLAUDE_CONFIG_DIR }, platform)
    : { ...env }
}
