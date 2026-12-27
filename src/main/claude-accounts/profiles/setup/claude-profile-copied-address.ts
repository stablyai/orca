import type { ClaudeProfileRouter } from '../routing/claude-profile-router'
import { readFile, realpath, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import {
  claudeLaunchExternalAuth,
  isCustomAnthropicBaseUrl
} from '../../../claude/structured/startup/claude-external-auth'
import { isPrivateHeader } from './claude-profile-private-settings'
import { CLAUDE_AUTH_ENV_VARS } from '../../runtime-auth/environment'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import { readUserClaudeConfigDir, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

function present(value: unknown) {
  return typeof value === 'string' ? !!value.trim() : value !== undefined
}

const keys = new Set<string>([
  ...CLAUDE_AUTH_ENV_VARS,
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_CLIENT_KEY'
])
const nameOf = (name: string, platform = process.platform) =>
  platform === 'win32' ? name.toUpperCase() : name

export function hasClaudeCredential(
  env: Record<string, unknown>,
  platform = process.platform
): boolean {
  return Object.entries(env).some(([name, value]) => {
    const key = nameOf(name, platform)
    if (!present(value)) {
      return false
    }
    if (key === 'ANTHROPIC_CUSTOM_HEADERS') {
      return (
        typeof value !== 'string' ||
        value
          .split(/\r?\n/)
          .some((line) => line.trim() && isPrivateHeader(line.split(':')[0].trim()))
      )
    }
    return (
      keys.has(key) ||
      (key.startsWith('CLAUDE_CODE_USE_') &&
        Object.values(claudeLaunchExternalAuth({ [key]: String(value) }, platform)).some(Boolean))
    )
  })
}

async function read(file: string) {
  const info = await lstatIfPresent(file)
  if (info && !info.isFile()) {
    throw new Error('Expected a regular file')
  }
  const raw = info ? await readFile(file, 'utf8') : null
  return { raw, mode: Number(info?.mode ?? 0o600) & 0o777 }
}

function parse(raw: string | null) {
  const value = raw === null ? {} : parseJsonWithoutByteOrderMark(raw)
  if (!isPlainRecord(value)) {
    throw new SyntaxError('Invalid account settings')
  }
  const { env = {} } = value
  if (!isPlainRecord(env)) {
    throw new SyntaxError('Invalid account settings')
  }
  const names = Object.keys(env).filter((name) => nameOf(name) === 'ANTHROPIC_BASE_URL')
  const address = names.map((name) => env[name]).find(isCustomAnthropicBaseUrl) ?? env[names[0]]
  const paired = present(value.apiKeyHelper) || hasClaudeCredential(env)
  return { raw, value, env, names, address, paired }
}

export async function checkSavedAccounts(router: ClaudeProfileRouter) {
  for (const account of router.savedAccounts()) {
    if (account.managedAuthRuntime !== 'wsl') {
      await router.checkAddress(account.id)
    }
  }
}

export async function checkCopiedAddress(
  profile: ClaudeProfileDescriptor,
  dataRoot: string,
  userHome: string,
  shell: NodeJS.ProcessEnv | (() => Promise<NodeJS.ProcessEnv | null>),
  defaults: NodeJS.ProcessEnv = {}
): Promise<string> {
  const { home, accountId, target } = profile
  const environment = typeof shell === 'function' ? {} : shell
  const file = join(home, 'settings.json')
  const stateFile = join(home, '.claude.json')
  const marker = join(dirname(home), 'address-checked.json')
  const pending = join(dirname(home), 'address-pending.json')
  const unmarked = async () => !(await lstatIfPresent(marker))
  if (!(await unmarked())) {
    return 'done'
  }
  const env = overlayEnvironmentVariables(
    environment,
    { ...defaults, CLAUDE_CODE_OAUTH_TOKEN: undefined },
    process.platform
  )
  if (hasClaudeCredential(env)) {
    return 'done'
  }
  const actual = await realpath(home)
  if (actual !== join(await realpath(dataRoot), 'claude-profiles', accountId, 'home')) {
    return 'done'
  }
  for (const dir of [
    join(userHome, '.claude'),
    join(userHome, '.config', 'claude'),
    readUserClaudeConfigDir(environment),
    readUserClaudeConfigDir(defaults)
  ]) {
    if (dir && (await lstatIfPresent(dir)) && (await realpath(dir)) === actual) {
      return 'done'
    }
  }
  const owner = parse((await read(join(dirname(home), 'profile.json'))).raw).value
  if (
    owner.version !== 1 ||
    owner.accountId !== accountId ||
    owner.runtime !== target.runtime ||
    (target.runtime === 'wsl' &&
      (typeof owner.distro !== 'string' ||
        owner.distro.trim().toLowerCase() !== target.distro.trim().toLowerCase()))
  ) {
    return 'done'
  }
  let settings: ReturnType<typeof parse> | undefined
  let stateRaw: string | null | undefined
  let state: ReturnType<typeof parse> | undefined
  let found = false
  try {
    for (let remaining = 4; ; remaining--) {
      const { raw, mode } = await read(file)
      if (!settings || settings.raw !== raw) {
        settings = parse(raw)
      }
      const { value, env, names, address, paired } = settings
      let candidate
      if (!paired && (address === undefined || isCustomAnthropicBaseUrl(address))) {
        const text = (await read(stateFile)).raw
        if (text !== stateRaw) {
          stateRaw = text
          try {
            state = parse(text)
          } catch {
            state = undefined
          }
        }
        candidate = state?.paired ? undefined : (address ?? state?.address)
      }
      const custom = isCustomAnthropicBaseUrl(candidate)
      if (custom && typeof shell === 'function') {
        const captured = await shell().catch(() => null)
        // Revalidate ownership, personal folders and settings after the login shell ran.
        return captured
          ? await checkCopiedAddress(profile, dataRoot, userHome, captured, defaults)
          : 'retry'
      }
      found ||= custom
      if (!(await unmarked())) {
        return 'done'
      }
      if (!custom) {
        const mark =
          address === '' && (await lstatIfPresent(pending))
            ? rename(pending, marker)
            : writePluginFileAtomically(marker, '{}', { mode: 0o600, isCurrent: unmarked })
        return await mark.then(
          () => 'done',
          () => (found ? 'failed' : 'retry')
        )
      }
      if (remaining === 0) {
        return 'failed'
      }
      const source = names.length ? 'settings.json' : '.claude.json'
      const updated = { ...env }
      for (const name of names.length ? names : ['ANTHROPIC_BASE_URL']) {
        updated[name] = ''
      }
      const contents = JSON.stringify({ ...value, env: updated }, null, 2)
      await writePluginFileAtomically(pending, JSON.stringify({ address: candidate, source }), {
        mode: 0o600,
        isCurrent: unmarked
      })
      await writePluginFileAtomically(file, `${contents}\n`, {
        mode,
        isCurrent: async () =>
          (await read(stateFile)).raw === stateRaw &&
          (await unmarked()) &&
          (await read(file)).raw === raw
      })
    }
  } catch (error) {
    if (found) {
      return 'failed'
    }
    return error instanceof SyntaxError ? 'done' : 'retry'
  }
}
