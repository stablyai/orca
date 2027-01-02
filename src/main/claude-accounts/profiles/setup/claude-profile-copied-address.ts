import type { ClaudeProfileRouter } from '../routing/claude-profile-router'
import { readFile, realpath, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import {
  claudeLaunchExternalAuth,
  isCustomAnthropicBaseUrl
} from '../../../claude/structured/startup/claude-external-auth'
import { isPrivateHeader, privateClaudeEnv } from './claude-profile-private-settings'
import { CLAUDE_AUTH_ENV_VARS } from '../../runtime-auth/environment'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import {
  readUserClaudeConfigDir,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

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

type Settings = ReturnType<typeof parse>

const ADDRESS_MARKER = 'address-checked.json'
const SIGN_IN_MARKER = 'sign-in-checked.json'
export const COPY_CHECK_MARKERS = [ADDRESS_MARKER, SIGN_IN_MARKER]

export async function checkSavedAccounts(router: ClaudeProfileRouter) {
  for (const account of router.savedAccounts()) {
    if (account.managedAuthRuntime !== 'wsl') {
      await router.checkAddress(account.id)
    }
  }
}

type ShellEnv = NodeJS.ProcessEnv | (() => Promise<NodeJS.ProcessEnv | null>)

// An inherited OAuth token never reaches a saved account.
function savedAccountEnv(environment: NodeJS.ProcessEnv, defaults: NodeJS.ProcessEnv) {
  return overlayEnvironmentVariables(
    environment,
    { ...defaults, CLAUDE_CODE_OAUTH_TOKEN: undefined },
    process.platform
  )
}

async function ownsAccountFolder(
  { home, accountId, target }: ClaudeProfileDescriptor,
  dataRoot: string,
  userHome: string,
  environment: NodeJS.ProcessEnv,
  defaults: NodeJS.ProcessEnv
): Promise<boolean> {
  const actual = await realpath(home)
  if (actual !== join(await realpath(dataRoot), 'claude-profiles', accountId, 'home')) {
    return false
  }
  for (const dir of [
    join(userHome, '.claude'),
    join(userHome, '.config', 'claude'),
    readUserClaudeConfigDir(environment),
    readUserClaudeConfigDir(defaults)
  ]) {
    if (dir && (await lstatIfPresent(dir)) && (await realpath(dir)) === actual) {
      return false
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
    return false
  }
  return true
}

const SIGN_IN_COMMANDS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh']

const decidesSignIn = ([name, value]: [string, unknown]): boolean =>
  hasClaudeCredential({ [name]: value }) ||
  (nameOf(name) === 'ANTHROPIC_BASE_URL' && isCustomAnthropicBaseUrl(value))

const hasCredential = ({ value, env }: Settings): boolean =>
  SIGN_IN_COMMANDS.some((key) => present(value[key])) || hasClaudeCredential(env)

/** Null when any private value is the account's own: a key and its address only go together. */
function withoutCopiedSignIn(account: Settings, personal: Settings) {
  const own = privateClaudeEnv(account.env)
  if (
    SIGN_IN_COMMANDS.some(
      (key) =>
        present(account.value[key]) && !isDeepStrictEqual(account.value[key], personal.value[key])
    ) ||
    Object.keys(own).some((name) => !isDeepStrictEqual(own[name], personal.env[name]))
  ) {
    return null
  }
  const settings = { ...account.value }
  for (const key of SIGN_IN_COMMANDS) {
    delete settings[key]
  }
  const env = Object.entries(account.env).filter((entry) => !decidesSignIn(entry))
  if (env.length > 0) {
    settings.env = Object.fromEntries(env)
  } else {
    delete settings.env
  }
  return settings
}

/** Drops the default home's sign-in that older syncs copied, once, so values put back later stay. */
async function removeCopiedSignIn(
  profile: ClaudeProfileDescriptor,
  dataRoot: string,
  userHome: string,
  shell: ShellEnv,
  defaults: NodeJS.ProcessEnv
): Promise<string> {
  const { home } = profile
  const marker = join(dirname(home), SIGN_IN_MARKER)
  if (await lstatIfPresent(marker)) {
    return 'done'
  }
  const environment = typeof shell === 'function' ? {} : shell
  // Without the copies, the environment's own key or gateway would take over.
  if (
    Object.entries(savedAccountEnv(environment, defaults)).some(decidesSignIn) ||
    !(await ownsAccountFolder(profile, dataRoot, userHome, environment, defaults))
  ) {
    return 'done'
  }
  const file = join(home, 'settings.json')
  const { raw, mode } = await read(file)
  const account = parse(raw)
  // An address without a key is setAsideKeylessAddress's to handle.
  if (hasCredential(account)) {
    if (typeof shell === 'function') {
      const captured = await shell()
      return captured
        ? await removeCopiedSignIn(profile, dataRoot, userHome, captured, defaults)
        : 'retry'
    }
    const source = join(
      resolveClaudeDefaultHome(userHome, readUserClaudeConfigDir(environment)),
      'settings.json'
    )
    const info = await stat(source).catch((error: unknown) => {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    })
    const personal = parse(info?.isFile() ? await readFile(source, 'utf8') : null)
    // Claude reads its older `.config.json` before `.claude.json`.
    const states = await Promise.all(
      ['.config.json', '.claude.json'].map(async (name) =>
        parse((await read(join(home, name))).raw)
      )
    )
    const settings = states.some(
      (state) => hasCredential(state) || isCustomAnthropicBaseUrl(state.address)
    )
      ? null
      : withoutCopiedSignIn(account, personal)
    if (settings) {
      const contents = `${JSON.stringify(settings, null, 2)}\n`
      await writePluginFileAtomically(file, contents, {
        mode,
        isCurrent: async () => (await read(file)).raw === raw
      })
      if ((await read(file)).raw !== contents) {
        return 'retry'
      }
    }
  }
  await writePluginFileAtomically(marker, '{}', { mode: 0o600 })
  return 'done'
}

export async function checkCopiedAddress(
  profile: ClaudeProfileDescriptor,
  dataRoot: string,
  userHome: string,
  shell: ShellEnv,
  defaults: NodeJS.ProcessEnv = {}
): Promise<string> {
  const signIn = await removeCopiedSignIn(profile, dataRoot, userHome, shell, defaults).catch(
    (error: unknown) => (error instanceof SyntaxError ? 'done' : 'retry')
  )
  const address = await setAsideKeylessAddress(profile, dataRoot, userHome, shell, defaults)
  return address === 'done' ? signIn : address
}

async function setAsideKeylessAddress(
  profile: ClaudeProfileDescriptor,
  dataRoot: string,
  userHome: string,
  shell: ShellEnv,
  defaults: NodeJS.ProcessEnv
): Promise<string> {
  const { home } = profile
  const environment = typeof shell === 'function' ? {} : shell
  const file = join(home, 'settings.json')
  const stateFile = join(home, '.claude.json')
  const marker = join(dirname(home), ADDRESS_MARKER)
  const pending = join(dirname(home), 'address-pending.json')
  const unmarked = async () => !(await lstatIfPresent(marker))
  if (!(await unmarked())) {
    return 'done'
  }
  if (hasClaudeCredential(savedAccountEnv(environment, defaults))) {
    return 'done'
  }
  if (!(await ownsAccountFolder(profile, dataRoot, userHome, environment, defaults))) {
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
          ? await setAsideKeylessAddress(profile, dataRoot, userHome, captured, defaults)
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
