import { homedir } from 'node:os'
import { join } from 'node:path'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { readClaudeGlobalConfig } from '../../../claude/configuration/claude-global-config'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { readClaudeSettingsFile } from './claude-settings-proxy'

/** True when Claude is set up to bill an API key or other endpoint, which has no subscription windows. */
export async function claudeUsesNonSubscriptionAuth(configDir?: string): Promise<boolean> {
  const userDir = readUserClaudeConfigDir(process.env)
  const [shellEnv, user, managed, globalConfig] = await Promise.all([
    // Cached only: a usage poll never starts shell work.
    hostShellEnvironment(true).catch(() => ({})),
    readClaudeSettingsFile(
      join(configDir || userDir || join(homedir(), '.claude'), 'settings.json')
    ),
    readClaudeSettingsFile(claudeManagedSettingsFile()),
    readClaudeGlobalConfig(userDir ? { CLAUDE_CONFIG_DIR: userDir } : {})
  ])
  const envSources: Record<string, unknown>[] = [process.env, shellEnv, user.env, managed.env]
  return (
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => envSources.some((env) => isSet(env[name]))) ||
    [user, managed, globalConfig ?? {}].some((settings) => isSet(settings.apiKeyHelper)) ||
    isSet(globalConfig?.primaryApiKey)
  )
}

function isSet(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}
