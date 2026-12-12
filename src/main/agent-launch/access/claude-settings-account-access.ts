import { readAgentAccessFile } from './agent-access-settings-reader'
import { claudePlatformManagedSettings } from './claude-platform-managed-settings'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import { homedir } from 'node:os'
import { claudeManagedSettingsFile } from '../../claude/configuration/claude-managed-settings-file'
import { CLAUDE_DEFAULT_SETTING_SOURCES } from '../../claude/structured/launch/claude-discovery-options'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import { isCustomAnthropicBaseUrl } from '../../claude/structured/startup/claude-external-auth'
import { normalizeAgentAccessEnvironment } from './project-agent-access-environment'
import {
  claudeStateLogin,
  claudeStateFileAsync,
  type ClaudeFolderLogin
} from '../../claude-accounts/sign-in/claude-account-folder'

export function claudeEnvironmentOverridesAccount(env: Readonly<NodeJS.ProcessEnv>): boolean {
  return (
    CLAUDE_AUTH_ENV_VARS.some((key) => Boolean(env[key])) ||
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined ||
    Boolean(env.ANTHROPIC_AWS_API_KEY) ||
    isCustomAnthropicBaseUrl(env.ANTHROPIC_BASE_URL) ||
    ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(
      (key) => !['', '0', 'false'].includes(env[key]?.trim().toLowerCase() ?? '')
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
  if (
    ('apiKeyHelper' in value && value.apiKeyHelper) ||
    ('customHeadersHelper' in value && value.customHeadersHelper) ||
    ('policyHelper' in value && value.policyHelper)
  ) {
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
    return (
      !env ||
      claudeEnvironmentOverridesAccount(env) ||
      ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR'].some((name) => Object.hasOwn(env, name))
    )
  }
  return false
}

async function checkedClaudeSettingSources(
  args: readonly string[],
  cwd?: string,
  additional: readonly unknown[] = []
): Promise<ReadonlySet<string> | null> {
  const values = [...additional]
  const defaults = new Set<string>(CLAUDE_DEFAULT_SETTING_SOURCES)
  let sources: Set<string> | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') {
      break
    }
    if (arg === '--settings') {
      const value = args[++index]
      if (!value) {
        return null
      }
      values.push(value)
    } else if (arg.startsWith('--settings=')) {
      values.push(arg.slice('--settings='.length))
    } else if (arg === '--setting-sources' || arg.startsWith('--setting-sources=')) {
      const previous = args[index - 1]
      const raw =
        arg === '--setting-sources' ? args[++index] : arg.slice('--setting-sources='.length)
      if (raw === undefined) {
        return null
      }
      const names = raw === '' ? [] : raw.split(',')
      if (names.some((name) => !defaults.has(name))) {
        return null
      }
      // A flag-like value of another option must never narrow the files we check.
      const ambiguous =
        previous?.startsWith('-') &&
        !previous.includes('=') &&
        !['-p', '--print', '-c', '--continue', '--verbose'].includes(previous)
      sources = ambiguous || sources ? defaults : new Set(names)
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
                : await readAgentAccessFile(resolve(cwd ?? process.cwd(), value))
            )
          : value
      if (settingsOverrideAccount(parsed)) {
        return null
      }
    } catch {
      return null
    }
  }
  return sources ?? defaults
}

async function managedSettingsFiles(env: Readonly<NodeJS.ProcessEnv>): Promise<Set<string> | null> {
  const base = claudeManagedSettingsFile(env)
  const dir = join(dirname(base), 'managed-settings.d')
  const files = new Set([base])
  try {
    for (const name of await readdir(dir)) {
      if (!name.startsWith('.') && name.endsWith('.json')) {
        files.add(join(dir, name))
      }
    }
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
      return null
    }
  }
  return files
}

// Claude keeps local settings in the working directory for home or foreign-owned checkouts.
async function addCheckoutSettings(files: Set<string>, root: string, home: string) {
  if (root === home) {
    return
  }
  const uid = process.getuid?.()
  if (uid !== undefined) {
    try {
      for (const path of [join(root, '.claude'), root, join(root, '.git')]) {
        const entry = await lstat(path)
        // If ownership depends on following a link, conservatively inspect the file.
        if (!entry.isSymbolicLink() && entry.uid !== uid) {
          return
        }
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      throw error
    }
  }
  files.add(join(root, '.claude', 'settings.local.json'))
}

// Local settings can live at the main checkout root even when a session starts in a linked worktree.
async function addLocalSettings(files: Set<string>, cwd: string, home: string) {
  files.add(join(cwd, '.claude', 'settings.local.json'))
  if (process.platform === 'win32') {
    return
  }
  for (let dir = await realpath(cwd); ; dir = dirname(dir)) {
    const marker = join(dir, '.git')
    try {
      const metadata = await stat(marker)
      if (metadata.isDirectory()) {
        await stat(join(marker, 'HEAD'))
        await addCheckoutSettings(files, dir, home)
        return
      }
      const gitdir = parseGitdirMarkerPayload(await readAgentAccessFile(marker))
      if (gitdir) {
        await addCheckoutSettings(files, dir, home)
        const admin = resolve(dir, gitdir)
        const common = resolve(admin, (await readAgentAccessFile(join(admin, 'commondir'))).trim())
        if (basename(common) === '.git') {
          await addCheckoutSettings(files, dirname(common), home)
        }
        return
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
    if (dirname(dir) === dir) {
      return
    }
  }
}

/** Read configuration only; credential helpers must never execute during admission. */
export async function claudeLaunchLogin(
  env: Readonly<NodeJS.ProcessEnv>,
  cwd?: string,
  args: readonly string[] = [],
  additional: readonly unknown[] = []
): Promise<ClaudeFolderLogin | null> {
  const sources = await checkedClaudeSettingSources(args, cwd, additional)
  if (!sources) {
    return null
  }
  const platform = await claudePlatformManagedSettings()
  if (!platform || platform.some(settingsOverrideAccount)) {
    return null
  }
  const home = env.CLAUDE_CONFIG_DIR || join(env.HOME ?? homedir(), '.claude')
  const state = await claudeStateFileAsync(env.CLAUDE_CONFIG_DIR, env.HOME ?? homedir())
  let login: ClaudeFolderLogin | null = null
  const managed = await managedSettingsFiles(env)
  if (!managed) {
    return null
  }
  const files = new Set([state, ...managed])
  if (sources.has('user')) {
    files.add(join(home, 'settings.json'))
  }
  if (cwd && sources.has('project')) {
    files.add(join(cwd, '.claude', 'settings.json'))
  }
  if (cwd && sources.has('local')) {
    try {
      await addLocalSettings(files, cwd, env.HOME ?? homedir())
    } catch {
      return null
    }
  }
  for (const file of files) {
    let text: string
    try {
      text = await readAgentAccessFile(file)
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      return null
    }
    // A zero-byte optional settings file contributes no policy. The state must prove a login.
    if (text === '' && file !== state) {
      continue
    }
    try {
      const parsed = parseJsonWithoutByteOrderMark(text)
      if (settingsOverrideAccount(parsed)) {
        return null
      }
      if (file === state && isRecord(parsed)) {
        login = claudeStateLogin(parsed)
      }
    } catch {
      return null
    }
  }
  return login
}
