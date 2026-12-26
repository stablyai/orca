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
