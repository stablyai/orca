import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import assert from 'node:assert/strict'
import { profileAccounts } from './antigravity-profile-accounts'
import { privateEntry } from '../antigravity-private-file'
import { pinAgyWorkerPath } from './agy-worker-path'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { homedir } from 'node:os'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { isNativeExecutable, resolveAgyBinary } from './agy-isolation-binary'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import { isSafeAntigravityConversationId } from '../antigravity-brain-paths'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { basename, join, dirname } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot
} from '../native-credential-slot'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  assertCommitted,
  profileDirectoryIdentity,
  readAntigravityHostPointer,
  requireAntigravityProfile
} from './antigravity-profile-paths'
export const terminalStore = (data: string, id: string) =>
  join(data, 'agy-sessions', nativeChatScratchFolderName(`terminal:${id}`))
const launches = new InFlightPromiseDedupe<string | null>(0)
async function launch(data: string, home: string) {
  const { locked, load, publish, ptr } = profileAccounts(data)
  return locked(async () => {
    const state = await load()
    if (state) {
      return (await publish(state), state.selectedAccountId)
    }
    const vault = join(data, 'antigravity-accounts', 'vault')
    const prior = (await privateEntry(ptr)) ?? (await privateEntry(vault))
    assert(!prior, 'Account recovery required.')
    return null
  }, home)
}
export async function pinnedProfile(data: string, id: string, home: string) {
  const dir = await requireAntigravityProfile(data, id, home)
  if (agyProfileRoutingEnabled()) {
    const row = (await profileAccounts(data).load())?.byId.get(id)
    assert(row && !row.needsReauth && !row.retiring, 'Antigravity profile is unavailable.')
    await assertCommitted(dir)
  }
  return dir
}

export async function selectedAgyProfile(data: string, userHome = homedir()) {
  if (agyProfileRoutingEnabled()) {
    const accountId = await launches.run(data, () => launch(data, userHome))
    const profileDir = accountId && (await pinnedProfile(data, accountId, userHome))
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
  const entry = async (name: string) => {
    const file = await lstatIfPresent(join(profile, app, name))
    if (
      file &&
      (!file.isFile() ||
        file.nlink !== 1n ||
        (process.getuid && Number(file.uid) !== process.getuid()))
    ) {
      throw new Error('Unsafe agy login file.')
    }
    return file
  }
  const unified = !!(await entry(ANTIGRAVITY_UNIFIED_SESSION_FILE))
  if (!(await entry(antigravityTokenFileForSlot(unified ? 'unified' : 'legacy')))?.size) {
    throw new Error('Missing private agy login.')
  }
  if (unified && !result.supportsUnified) {
    throw new Error('Update agy to use this login.')
  }
  await assertCommitted(profile)
  return { ...result, unified }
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
        env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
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
  env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  env.AGY_UNIFIED_LOGIN = String(capability.unified)
  env.ORCA_AGY_PIN = `id:${basename(profile)}`
  env.ORCA_AGY_USER_DATA = data
  env.GEMINI_HOME = profile
  await pinAgyWorkerPath(env, capability.binaryPath)
  const profileIdentity = await profileDirectoryIdentity(profile)
  await pinnedProfile(data, basename(profile), user)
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

export async function resolveAgyAvatarSource(
  launch: Awaited<ReturnType<typeof resolveAgyProfileLaunch>> | null,
  inherited: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal
) {
  const env = launch?.env ?? inherited
  const userHome = antigravityUserHome(env)
  const profile = launch?.profileDir
  if (profile) {
    assert.equal(await profileDirectoryIdentity(profile), launch.profileIdentity)
    const app = join(profile, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)
    await profileDirectoryIdentity(app)
    // The login copier seeds missing IDs. Avatar runs must never repair the source.
    assert((await privateEntry(join(app, 'installation_id')))?.isFile())
    return { program: launch.program, source: profile, env }
  }
  const result = await probeAgyIsolationCapability({
    command: launch?.program ?? 'agy',
    pathEnv: env.PATH ?? env.Path,
    userHome,
    signal
  })
  assert(result.status === 'supported')
  return { program: result.binaryPath, source: join(userHome, '.gemini'), env }
}
