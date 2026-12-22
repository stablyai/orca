import { AGY_FILE_STORAGE } from './agy-file-storage'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import assert from 'node:assert/strict'
import { mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import * as credentials from '../native-credential-codec'
import { decodeUtf8CredentialBytes } from '../native-file-credential-stage'
import { privateEntry, readPrivateBytes } from '../antigravity-private-file'
import { pinAgyWorkerPath } from './agy-worker-path'
import { antigravityUserHome, linkAntigravityFolder } from '../antigravity-chat-user-skills'
import { homedir } from 'node:os'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { isNativeExecutable, resolveAgyBinary } from './agy-isolation-binary'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import { isSafeAntigravityConversationId } from '../antigravity-brain-paths'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { basename, join, dirname } from 'node:path'
import { privateFile } from './antigravity-history-destination'
import * as slots from '../native-credential-slot'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  antigravityProfileAppDataDir,
  assertCommitted,
  profileDirectoryIdentity,
  readAntigravityHostPointer
} from './antigravity-profile-paths'
import { selectedAgyAccountId, pinnedProfile } from './agy-launch-selection'
export { PublicationPending, interactive } from './agy-launch-selection'
export { selectedAgyAccountId, pinnedProfile }
const tokenName = slots.antigravityTokenFileForSlot
export const terminalStore = (data: string, id: string) =>
  join(data, 'agy-sessions', nativeChatScratchFolderName(`terminal:${id}`))
export async function selectedAgyProfile(data: string, userHome = homedir(), retry = true) {
  if (agyProfileRoutingEnabled()) {
    const accountId = await selectedAgyAccountId(data, userHome, retry)
    const profileDir = accountId && (await pinnedProfile(data, accountId, userHome, false))
    return profileDir && accountId ? { kind: 'managed' as const, accountId, profileDir } : null
  }
  const selection = await readAntigravityHostPointer(data, { userHome })
  if (selection.kind === 'invalid') {
    throw new Error(`Cannot launch agy: ${selection.reason}`)
  }
  if (selection.kind !== 'managed') {
    return null
  }
  await assertCommitted(selection.profileDir)
  return selection
}

export function rejectAgyDirectoryOverrides(args: readonly string[]) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      break
    }
    if (/^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/i.test(arg)) {
      throw new Error('Cannot override directories for a managed agy account.')
    }
    if (args[0] !== 'acp' && i > 0 && arg === 'acp') {
      throw new Error('Managed agy requires acp as the first argument.')
    }
    if (args[0] !== 'acp' && ['-p', '--print', '-print'].includes(arg)) {
      i++
    }
  }
}

export async function managedAgyAcpCommand<T extends { command: string }>(
  launch: T,
  path: string,
  home: string,
  profile: string
) {
  const { binaryPath, version, unified } = await managedAgyBinary(
    launch.command,
    path,
    home,
    profile
  )
  return { ...launch, command: binaryPath, version, unified }
}

async function managedAgyBinary(
  command: string,
  pathEnv: string,
  userHome: string,
  profile: string,
  signal?: AbortSignal
) {
  const result = await probeAgyIsolationCapability({ command, pathEnv, userHome, signal })
  if (result.status !== 'supported') {
    throw new Error(`Cannot isolate this agy installation (${result.status}).`)
  }
  const app = ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
  const entry = (name: string) => privateFile(join(profile, app, name))
  const unified = !!(await entry(slots.ANTIGRAVITY_UNIFIED_SESSION_FILE))
  if (!(await entry(tokenName(unified ? 'unified' : 'legacy')))?.size) {
    throw new Error('Missing private agy login.')
  }
  if (unified && !result.supportsUnified) {
    throw new Error('Update agy to use this login.')
  }
  await assertCommitted(profile)
  return { ...result, unified }
}

export const sharedAgyHistory = (home = homedir()) =>
  join(home, '.gemini', ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)

async function linkTerminalHistory(profile: string, home: string) {
  const links: { link: string; target: string }[] = []
  for (const name of ['conversations', 'brain']) {
    const shared = join(sharedAgyHistory(home), name)
    await mkdir(shared, { recursive: true, mode: 0o700 })
    const target = await realpath(shared)
    assert((await stat(target)).isDirectory(), `Expected a history folder at ${shared}.`)
    const link = join(antigravityProfileAppDataDir(profile), name)
    const entry = await privateEntry(link)
    if (entry?.isSymbolicLink() && (await realpath(link).catch(() => null)) === target) {
      continue
    }
    const occupied = entry && !entry.isSymbolicLink()
    if (occupied && (!entry.isDirectory() || (await readdir(link)).length)) {
      throw new Error(`${link} is not empty. Move it aside and try again.`)
    }
    links.push({ link, target })
  }
  for (const { link, target } of links) {
    await linkAntigravityFolder(link, target, process.platform)
    assert((await privateEntry(link))?.isSymbolicLink())
  }
}

export async function resolveAgyProfileLaunch(
  data: string,
  pin: string,
  args: string[],
  inherited: NodeJS.ProcessEnv,
  command = inherited.ORCA_AGY_BINARY ?? 'agy',
  signal?: AbortSignal
) {
  if (inherited.ORCA_AGY_RESOLVING) {
    throw new Error('Recursive agy launcher on PATH.')
  }
  const user = antigravityUserHome(inherited)
  const account = pin === 'current' ? (inherited.ORCA_AGY_PIN ?? pin) : pin
  const path = inherited.PATH ?? inherited.Path ?? ''
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(inherited)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  const profile =
    account === 'current'
      ? (await selectedAgyProfile(data, user))?.profileDir
      : account === 'default'
        ? undefined
        : account.startsWith('id:')
          ? await pinnedProfile(data, account.slice(3), user)
          : null
  if (profile === null) {
    throw new Error('Invalid agy launch account.')
  }
  if (!profile) {
    const binary = await resolveAgyBinary(command, path, signal)
    if (!binary) {
      throw new Error('Could not find agy on PATH.')
    }
    if (!(await isNativeExecutable(binary.binaryPath))) {
      env.ORCA_AGY_RESOLVING = '1'
    }
    env.ORCA_AGY_PIN = 'default'
    const id = args[1]
    if (
      agyProfileRoutingEnabled() &&
      args.length === 2 &&
      args[0] === '--conversation' &&
      isSafeAntigravityConversationId(id)
    ) {
      const slot = terminalStore(data, id)
      const db = join(slot, 'conversations', `${id}.db`)
      const live = join(user, '.gemini', 'antigravity-cli', 'conversations', `${id}.db`)
      const entry = await privateEntry(db)
      if (
        entry?.isFile() &&
        entry.nlink === 1n &&
        !(await privateEntry(`${db}.migrating`)) &&
        !(await privateEntry(live))
      ) {
        for (const dir of [dirname(slot), slot, dirname(db)]) {
          assert((await privateEntry(dir))?.isDirectory())
        }
        Object.assign(env, AGY_FILE_STORAGE)
        args = ['--gemini_dir', dirname(slot), '--app_data_dir', basename(slot), ...args]
      }
    }
    return { program: binary.binaryPath, args, env }
  }
  rejectAgyDirectoryOverrides(args)
  const capability = await managedAgyBinary(command, path, user, profile, signal)
  const app = ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
  scrubAgyOrcaHomeEnvironment(env, inherited)
  for (const key of Object.keys(env)) {
    if (/^(?:AGY_CLI_FORCE_FILE_TOKEN_STORAGE|AGY_UNIFIED_LOGIN|GEMINI_HOME)$/i.test(key)) {
      delete env[key]
    }
  }
  Object.assign(env, AGY_FILE_STORAGE)
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  env.AGY_UNIFIED_LOGIN = String(capability.unified)
  env.ORCA_AGY_PIN = `id:${basename(profile)}`
  env.ORCA_AGY_USER_DATA = data
  env.GEMINI_HOME = profile
  await pinAgyWorkerPath(env, capability.binaryPath)
  const profileIdentity = agyProfileRoutingEnabled() ? await avatarIdentity(profile) : undefined
  if (profileIdentity) {
    env.ORCA_AGY_HOST_HOME = inherited.ORCA_AGY_HOST_HOME || homedir()
    await linkTerminalHistory(profile, env.ORCA_AGY_HOST_HOME)
  }
  await pinnedProfile(data, basename(profile), user, false)
  return {
    program: capability.binaryPath,
    args:
      args[0] === 'acp'
        ? ['acp', '--gemini-dir', profile, '--app-data-dir', app, ...args.slice(1)]
        : ['--gemini_dir', profile, '--app_data_dir', app, ...args],
    env,
    profileDir: profile,
    profileIdentity
  }
}

const avatarIdentity = (profile: string) =>
  Promise.all([profile, antigravityProfileAppDataDir(profile)].map(profileDirectoryIdentity))

type Login = credentials.AntigravityNativeCredential
export async function resolveAgyAvatarSource(
  system: (user: string, folder: string, env: NodeJS.ProcessEnv) => Promise<Login | undefined>,
  launch: Awaited<ReturnType<typeof resolveAgyProfileLaunch>> | null,
  inherited: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal
) {
  let program = launch?.program
  const env = launch?.env ?? inherited
  const userHome = antigravityUserHome(env)
  const profile = launch?.profileDir
  const app = ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
  const check = async () =>
    assert.deepEqual(await avatarIdentity(profile!), launch?.profileIdentity)
  if (profile) {
    await check()
  } else {
    const command = program ?? 'agy'
    const pathEnv = env.PATH ?? env.Path
    const result = await probeAgyIsolationCapability({ command, pathEnv, userHome, signal })
    assert(result.status === 'supported')
    program = result.binaryPath
  }
  return async function stage(folder: string, args: string[], runId: string) {
    const home = join(folder, '.gemini')
    const auth: NodeJS.ProcessEnv = { GEMINI_HOME: home, ...AGY_FILE_STORAGE }
    const target = join(home, app)
    const put = (name: string, bytes: Buffer | string) =>
      writeFile(join(target, name), bytes, { mode: 0o600, flag: 'wx' })
    await mkdir(target, { recursive: true, mode: 0o700 })
    let login
    if (profile) {
      await check()
      const read = async (name: string, limit: number) => {
        const path = join(profile, app, name)
        const entry = await privateFile(path)
        return entry && readPrivateBytes(path, entry, limit)
      }
      const id = await read('installation_id', 128)
      assert(id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id.toString().trim()))
      const settings = await read('settings.json', 1024 * 1024)
      const unified = env.AGY_UNIFIED_LOGIN === 'true'
      const token = await read(tokenName(unified ? 'unified' : 'legacy'), 65536)
      assert(token)
      login = credentials.parseAntigravityNativeCredential(decodeUtf8CredentialBytes(token))
      assert.equal(login.unified, unified)
      await check()
      await put('installation_id', id)
      if (settings) {
        await put('settings.json', settings)
      }
    } else {
      login = await system(userHome, folder, env)
    }
    if (login) {
      auth.AGY_UNIFIED_LOGIN = String(login.unified)
      await put(tokenName(login.unified ? 'unified' : 'legacy'), login.contents)
      if (login.unified) {
        await put(slots.ANTIGRAVITY_UNIFIED_SESSION_FILE, '')
      }
    }
    const homeId = await profileDirectoryIdentity(home)
    const current = (path: string) => profileDirectoryIdentity(path).catch(() => null)
    return {
      valid: async () => (await current(folder)) === runId && (await current(home)) === homeId,
      program,
      args: ['--gemini_dir', home, '--app_data_dir', app, ...args],
      env: overlayEnvironmentVariables(env, auth, process.platform)
    }
  }
}
