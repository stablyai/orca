import { join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { claudeManagedSettingsFile } from '../claude/configuration/claude-managed-settings-file'
import { claudeStructuredLaunchArgs } from '../claude/structured/launch/claude-structured-launch-args'
import { MAX_AGENT_STATE_FILE_BYTES } from '../codex/configuration/agent-state-file-reader'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../claude/structured/lifecycle/claude-structured-acquisition-message'

function subscriptionSettings(json: string): boolean {
  const value: unknown = JSON.parse(json)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  if ('apiKeyHelper' in value && value.apiKeyHelper) {
    return false
  }
  if (!('env' in value)) {
    return true
  }
  const env = value.env
  return (
    !!env &&
    typeof env === 'object' &&
    !Object.entries(env).some(
      ([name, val]) => CLAUDE_NON_SUBSCRIPTION_ENV.some((key) => key === name) && !!val
    )
  )
}

async function settingsFileUsesSubscription(path: string, optional: boolean): Promise<boolean> {
  try {
    const read = await readNodeFileWithinLimit(path, MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    })
    return subscriptionSettings(read.buffer.toString('utf8'))
  } catch (error) {
    return optional && isDefinitiveAbsence(error)
  }
}

export async function claudeBotUsesSubscription(
  home: string,
  cwd: string,
  args: string[]
): Promise<boolean> {
  const { extraArgs } = claudeStructuredLaunchArgs(args)
  if ('settings' in extraArgs) {
    const settings = extraArgs.settings?.trim()
    if (
      !settings ||
      !(settings.startsWith('{')
        ? subscriptionSettings(settings)
        : await settingsFileUsesSubscription(resolve(cwd, settings), false))
    ) {
      return false
    }
  }
  const paths = [
    claudeManagedSettingsFile(),
    join(home, 'settings.json'),
    join(cwd, '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.local.json')
  ]
  return (await Promise.all(paths.map((path) => settingsFileUsesSubscription(path, true)))).every(
    Boolean
  )
}
