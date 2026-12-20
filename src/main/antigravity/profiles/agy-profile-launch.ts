import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import assert from 'node:assert/strict'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { generationCache, privateEntry } from '../antigravity-private-file'
import * as paths from './antigravity-profile-paths'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { pinAgyWorkerPath } from './agy-worker-path'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { homedir } from 'node:os'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { isNativeExecutable, resolveAgyBinary } from './agy-isolation-binary'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import { basename, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot
} from '../native-credential-slot'
const {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  assertCommitted,
  readAntigravityHostPointer,
  requireAntigravityProfile
} = paths
export const row = lazyZodSchema(() =>
  z.object({
    id: z.string().refine(paths.isValidAntigravityAccountId),
    email: z.string().nullable(),
    subject: z.string().nullable(),
    displayName: z.string().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    authMethod: z.string(),
    needsReauth: z.boolean(),
    retiring: z.string().optional(),
    signedOutAt: z.number().optional(),
    grant: z.string().optional()
  })
)
export const metadata = lazyZodSchema(() => {
  const text = z.string().min(1)
  return z
    .object({ revision: text, accounts: z.array(row), selectedAccountId: text.nullable() })
    .transform((s) => ({ ...s, byId: new Map(s.accounts.map((a) => [a.id, a])) }))
    .refine((s) => s.byId.size === s.accounts.length)
    .refine((s) => s.selectedAccountId === null || s.byId.has(s.selectedAccountId))
})
export type ProfileAccounts = z.infer<typeof metadata>
export const selectedRow = (s: ProfileAccounts) => s.byId.get(s.selectedAccountId ?? '')
const cache = generationCache<ProfileAccounts>()
const launches = new InFlightPromiseDedupe<string | null>(0)
export const limit = 4 * 1024 * 1024
export function profileIndex(data: string) {
  const [root, ptr] = [paths.antigravityProfilesRoot(data), paths.antigravityHostPointerPath(data)]
  const [file, lock] = [join(root, '.accounts.json'), join(root, '.locks', 'accounts')]
  const parse = (e: NonNullable<Awaited<ReturnType<typeof privateEntry>>>) =>
    cache(file, e, async () => metadata.parse(JSON.parse(await paths.readPrivate(file, e, limit))))
  const load = () => privateEntry(file).then((e) => (e ? parse(e) : null))
  const writePtr = (d: string | null, u?: boolean) =>
    paths.writeAntigravityHostPointer(data, d, { unavailable: u })
  async function publish(state: ProfileAccounts, force = false, sync = false) {
    const [selected, key] = [selectedRow(state), state.selectedAccountId ?? '']
    const dir = selected ? paths.antigravityProfileDir(data, selected.id) : null
    const wanted = selected?.needsReauth ? 'sign-in-required' : (dir ?? paths.SYSTEM_DEFAULT)
    const matches = async (repair = false) => {
      const e = await privateEntry(ptr)
      const onErr = (x: unknown) => (repair && x instanceof TypeError ? null : Promise.reject(x))
      return !!e && (await paths.readPrivate(ptr, e).catch(onErr)) === wanted
    }
    if (!force && (await matches(true))) {
      const active = selected && !selected.needsReauth
      if (dir && active) {
        await paths.privateDirectory(dir, false)
        await paths.privateDirectory(paths.antigravityProfileAppDataDir(dir), false)
      }
      void ((sync || sel.current() !== key) && sel.note(state))
      return void (active && sel.target() !== key && sel.noteVerifiedLogin(key))
    }
    await writePtr(dir, selected?.needsReauth)
    assert(await matches(), 'Incorrect host pointer.')
    sel.note(state)
  }
  async function launch(userHome: string) {
    await paths.profileContext(data, userHome)
    await paths.privateDirectory(root, true)
    await paths.profileDirectoryIdentity(root)
    const dir = join(root, '.locks')
    await paths.privateDirectory(dir, true)
    const keys = () => Promise.all([root, dir].map(paths.profileDirectoryIdentity))
    const expected = await keys()
    const checkParent = async () => assert.deepEqual(await keys(), expected)
    const readSelection = async () => {
      const state = await load()
      if (state) {
        return (await publish(state), state.selectedAccountId)
      }
      const vault = join(data, 'antigravity-accounts', 'vault')
      const prior = (await privateEntry(ptr)) ?? (await privateEntry(vault))
      assert(!prior, 'Account recovery required.')
      return null
    }
    return withFileTransactionLock(lock, readSelection, { checkParent })
  }
  return { root, ptr, file, lock, load, launch, publish, writePtr }
}
export async function pinnedProfile(data: string, id: string, home: string) {
  const dir = await requireAntigravityProfile(data, id, home)
  if (agyProfileRoutingEnabled()) {
    const row = (await profileIndex(data).load())?.byId.get(id)
    assert(row && !row.needsReauth && !row.retiring, 'Antigravity profile is unavailable.')
    await assertCommitted(dir)
  }
  return dir
}

export async function selectedAgyProfile(data: string, userHome = homedir()) {
  if (agyProfileRoutingEnabled()) {
    const accountId = await launches.run(data, () => profileIndex(data).launch(userHome))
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
  await pinnedProfile(data, basename(profile), user)
  return {
    program: capability.binaryPath,
    args:
      args[0] === 'acp'
        ? ['acp', '--gemini-dir', profile, '--app-data-dir', app, ...args.slice(1)]
        : ['--gemini_dir', profile, '--app_data_dir', app, ...args],
    env
  }
}
