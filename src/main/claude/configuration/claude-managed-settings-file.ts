import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'

/** Claude's machine-wide managed settings folder (honoring `CLAUDE_CODE_MANAGED_SETTINGS_PATH`). */
export function claudeManagedSettingsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = readEnvironmentVariable(
    env,
    'CLAUDE_CODE_MANAGED_SETTINGS_PATH',
    platform
  )?.trim()
  if (override) {
    return override.toLowerCase().endsWith('.json') ? dirname(override) : override
  }
  return claudeSystemManagedDir(env, platform)
}

/** The fixed per-OS folder Claude reads machine-wide policy from, ignoring any override. */
function claudeSystemManagedDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const programFiles = readEnvironmentVariable(env, 'PROGRAMFILES', platform) || 'C:\\Program Files'
  return platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32'
      ? join(programFiles, 'ClaudeCode')
      : '/etc/claude-code'
}

/** Claude's machine-wide managed-settings.json, which wins over the user's settings.json. */
export function claudeManagedSettingsFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = readEnvironmentVariable(
    env,
    'CLAUDE_CODE_MANAGED_SETTINGS_PATH',
    platform
  )?.trim()
  if (override && override.toLowerCase().endsWith('.json')) {
    return override
  }
  return join(claudeManagedSettingsDir(env, platform), 'managed-settings.json')
}

/** Claude's machine-wide managed-mcp.json; while it exists Claude refuses `--strict-mcp-config`.
 *  Claude only looks in the per-OS folder here, so `CLAUDE_CODE_MANAGED_SETTINGS_PATH` does not
 *  move it. */
export function claudeManagedMcpFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  return join(claudeSystemManagedDir(env, platform), 'managed-mcp.json')
}

export async function claudeManagedMcpPresent(file = claudeManagedMcpFile()): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false
  )
}
