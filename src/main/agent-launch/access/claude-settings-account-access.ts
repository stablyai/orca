import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { claudeManagedSettingsFile } from '../../claude/configuration/claude-managed-settings-file'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import { normalizeAgentAccessEnvironment } from './project-agent-access-environment'
import { claudeStateFileAsync } from '../../claude-accounts/sign-in/claude-account-folder'

export function claudeEnvironmentOverridesAccount(env: Readonly<NodeJS.ProcessEnv>): boolean {
  return (
    CLAUDE_AUTH_ENV_VARS.some((key) => Boolean(env[key])) ||
    Boolean(env.ANTHROPIC_AWS_API_KEY) ||
    ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((key) =>
      /^(1|true|yes|on)$/i.test(env[key] ?? '')
    ) ||
    (env.ANTHROPIC_CUSTOM_HEADERS ?? '').split(/\r?\n/).some((header) => {
      const name = header.split(':', 1)[0].trim()
      return /^(authorization|proxy-authorization|x-api-key|api-key)$/i.test(name)
    })
  )
}

function settingsOverrideAccount(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return true
  }
  if ('apiKeyHelper' in value && value.apiKeyHelper) {
    return true
  }
  if ('env' in value && value.env) {
    if (typeof value.env !== 'object' || Array.isArray(value.env)) {
      return true
    }
    const entries = Object.entries(value.env)
    if (entries.some(([, item]) => typeof item !== 'string')) {
      return true
    }
    const env = normalizeAgentAccessEnvironment(Object.fromEntries(entries))
    return !env || claudeEnvironmentOverridesAccount(env)
  }
  return false
}

export async function claudeArgumentSettingsOverrideAccount(
  args: readonly string[],
  cwd?: string,
  additional: readonly unknown[] = []
): Promise<boolean> {
  const values = [...additional]
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') {
      break
    }
    if (arg === '--settings') {
      const value = args[++index]
      if (!value) {
        return true
      }
      values.push(value)
    } else if (arg.startsWith('--settings=')) {
      values.push(arg.slice('--settings='.length))
    }
  }
  for (const value of values) {
    if (value === undefined) {
      continue
    }
    try {
      const parsed: unknown =
        typeof value === 'string'
          ? JSON.parse(
              value.trim().startsWith('{')
                ? value
                : await readFile(resolve(cwd ?? process.cwd(), value), 'utf8')
            )
          : value
      if (settingsOverrideAccount(parsed)) {
        return true
      }
    } catch {
      return true
    }
  }
  return false
}

/** Read configuration only; credential helpers must never execute during admission. */
export async function claudeSettingsOverrideAccount(
  env: Readonly<NodeJS.ProcessEnv>,
  cwd?: string,
  args: readonly string[] = [],
  additional: readonly unknown[] = []
): Promise<boolean> {
  if (await claudeArgumentSettingsOverrideAccount(args, cwd, additional)) {
    return true
  }
  const home = env.CLAUDE_CONFIG_DIR || join(env.HOME ?? homedir(), '.claude')
  const files = new Set([
    join(home, 'settings.json'),
    await claudeStateFileAsync(env.CLAUDE_CONFIG_DIR, env.HOME ?? homedir()),
    claudeManagedSettingsFile(env)
  ])
  for (let path = cwd; path; path = dirname(path) === path ? undefined : dirname(path)) {
    files.add(join(path, '.claude', 'settings.json'))
    files.add(join(path, '.claude', 'settings.local.json'))
  }
  for (const file of files) {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      return true
    }
    try {
      if (settingsOverrideAccount(JSON.parse(text))) {
        return true
      }
    } catch {
      return true
    }
  }
  return false
}
