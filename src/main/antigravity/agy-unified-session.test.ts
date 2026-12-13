import { lstat, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { agyCredentialPresenceWithSlot } from './agy-credential-presence'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'
import { copyAgyLoginIntoAppDataDir, copyAgyLoginIntoOrcaHome } from './agy-login-copy'
import { AGY_NO_LOGIN_MARKER } from './agy-stranded-login'
import {
  AGY_UNIFIED_SESSION_FLAG,
  agyKeychainUnifiedLogin,
  syncAgyUnifiedSessionFlag
} from './agy-unified-session'
import {
  antigravityAgyUnifiedLogin,
  noteAgyLoginChanged,
  noteAntigravityAgySignedIn
} from './antigravity-chat-route'
import { stripAntigravitySessionSlotDir } from './antigravity-session-slot-cleanup'
import { antigravityKeyringFallbackMarker } from './native-credential-backend'

vi.mock('@orca/process-host', async (original) => ({
  ...(await original<object>()),
  runProcess: vi.fn()
}))

// The macOS keychain as `security` and the lock check answer it: which accounts hold an item.
const keychain = { accounts: new Set<string>(), timesOut: false }
const securityCalls = () =>
  vi.mocked(runProcess).mock.calls.filter(([spec]) => spec.program === '/usr/bin/security')

const roots: string[] = []
const clean: NodeJS.ProcessEnv = {}
let home: string
let own: string
let folder: string

beforeEach(async () => {
  keychain.accounts = new Set(['antigravity-unified'])
  keychain.timesOut = false
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.mocked(runProcess).mockReset()
  vi.mocked(runProcess).mockImplementation(async (spec) => {
    const account = spec.args?.[spec.args.indexOf('-a') + 1] ?? ''
    const found = spec.program === '/usr/bin/security' && keychain.accounts.has(account)
    return {
      code: spec.program === '/usr/bin/osascript' || found ? 0 : 44,
      signal: null,
      stderr: '',
      stdout:
        spec.program === '/usr/bin/osascript'
          ? 'unlocked\n'
          : found
            ? `keychain: "/k/login.keychain-db"\n    "acct"<blob>="${account}"\n`
            : '',
      timedOut: keychain.timesOut,
      outputTruncated: false
    }
  })
  home = await mkdtemp(join(tmpdir(), 'orca-agy-unified-'))
  roots.push(home)
  own = join(home, '.gemini', 'antigravity-cli')
  folder = join(home, 'slot')
  await mkdir(own, { recursive: true })
  await mkdir(folder)
  await writeFile(join(own, AGY_UNIFIED_SESSION_FLAG), '')
})
afterEach(async () => {
  vi.restoreAllMocks()
  noteAgyLoginChanged()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const flag = () => lstat(join(folder, AGY_UNIFIED_SESSION_FLAG)).catch(() => null)
const sync = (google = true, env = clean) => syncAgyUnifiedSessionFlag(folder, home, google, env)

it('finds the unified keychain login only where no legacy login takes its place', async () => {
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('active')
  expect(securityCalls()).toHaveLength(2)

  keychain.accounts.add('antigravity')
  vi.mocked(runProcess).mockClear()
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')
  expect(securityCalls()).toHaveLength(1)

  keychain.accounts = new Set()
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')

  keychain.accounts = new Set(['antigravity-unified'])
  keychain.timesOut = true
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('unknown')
})

it('asks the keychain nothing without the flag, on a file-store launch, or in a keyring fallback', async () => {
  expect(await agyKeychainUnifiedLogin(home, { SSH_TTY: '/dev/ttys001' })).toBe('inactive')
  const marker = antigravityKeyringFallbackMarker(home)
  await mkdir(join(marker, '..'), { recursive: true })
  await writeFile(marker, '')
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')
  // agy returns to the keychain once the marker is an hour old.
  const old = new Date(0)
  await utimes(marker, old, old)
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('active')
  vi.mocked(runProcess).mockClear()
  await rm(join(own, AGY_UNIFIED_SESSION_FLAG))
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')
  expect(runProcess).not.toHaveBeenCalled()
})

it('lets a legacy token file selected into agy’s folder win over the unified login', async () => {
  await writeFile(join(folder, AGY_UNIFIED_SESSION_FLAG), '')
  await writeFile(join(own, 'antigravity-oauth-token'), '{"access_token":"a"}')
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')
  await sync()
  expect(await flag()).toBeNull()
  expect(securityCalls()).toHaveLength(0)
  expect(await agyCredentialPresenceWithSlot(home, { env: clean })).toEqual({
    presence: 'present',
    unified: false
  })
})

it('reports a login held only in the unified keychain item as present and unified', async () => {
  expect(await agyCredentialPresenceWithSlot(home, { env: clean })).toEqual({
    presence: 'present',
    unified: true
  })
  for (const [spec] of vi.mocked(runProcess).mock.calls) {
    expect(spec.args).not.toContain('-w')
    expect(spec.args).not.toContain('-g')
  }
})

it('recognizes the unified login from the session flag in the Gemini home', async () => {
  await rm(join(own, AGY_UNIFIED_SESSION_FLAG))
  const sessionFlag = join(home, '.gemini', 'antigravity-unified-session')
  await writeFile(sessionFlag, '')

  expect(
    await Promise.all([
      agyKeychainUnifiedLogin(home, clean),
      agyCredentialPresenceWithSlot(home, { env: clean })
    ])
  ).toEqual(['active', { presence: 'present', unified: true }])
  await sync()
  expect((await flag())?.isFile()).toBe(true)

  await writeFile(join(own, 'antigravity-oauth-token'), '{"access_token":"selected"}')
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')
  expect(await agyCredentialPresenceWithSlot(home, { env: clean })).toEqual({
    presence: 'present',
    unified: false
  })
  await sync()
  expect(await flag()).toBeNull()

  await rm(join(own, 'antigravity-oauth-token'))
  await rm(sessionFlag)
  expect(await agyKeychainUnifiedLogin(home, clean)).toBe('inactive')
})

it('writes the flag as a regular empty file, never through what already sits at its path', async () => {
  const path = join(folder, AGY_UNIFIED_SESSION_FLAG)
  const target = join(home, 'elsewhere')
  await symlink(target, path)
  await sync()
  expect((await flag())?.isFile()).toBe(true)
  expect(await lstat(target).catch(() => null)).toBeNull()

  await rm(path)
  await mkdir(join(path, 'nested'), { recursive: true })
  await sync()
  const written = await flag()
  expect([written?.isFile(), written?.size, (written?.mode ?? 0) & 0o777]).toEqual([true, 0, 0o600])
})

it('removes a stale flag once the unified login no longer signs the chat in', async () => {
  const stale = async (change: () => void | Promise<void>, google = true) => {
    await writeFile(join(folder, AGY_UNIFIED_SESSION_FLAG), '')
    await change()
    await sync(google)
    return (await flag()) !== null
  }
  expect(await stale(() => {}, false)).toBe(false)
  expect(await stale(() => void keychain.accounts.add('antigravity'))).toBe(false)
  expect(await stale(() => void (keychain.accounts = new Set()))).toBe(false)
  // An unanswered keychain says nothing, so a working chat keeps its flag.
  expect(await stale(() => void (keychain.timesOut = true))).toBe(true)
})

it('leaves the flag alone where agy keeps its login in a file', async () => {
  await writeFile(join(folder, AGY_UNIFIED_SESSION_FLAG), '')
  await sync(false, { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' })
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  await sync(false)
  expect(await flag()).not.toBeNull()
  expect(runProcess).not.toHaveBeenCalled()
})

it('stages the flag, with no token file, into each folder Orca runs agy with', async () => {
  expect(await copyAgyLoginIntoAppDataDir(folder, home, true, clean)).toBe(true)
  expect((await readdir(folder)).sort()).toEqual([AGY_UNIFIED_SESSION_FLAG, AGY_NO_LOGIN_MARKER])

  const naming = join(home, 'naming')
  await mkdir(join(naming, 'antigravity-acp'), { recursive: true })
  await copyAgyLoginIntoOrcaHome(naming, home, true, clean)
  expect((await readdir(join(naming, 'antigravity-acp'))).sort()).toEqual([
    AGY_UNIFIED_SESSION_FLAG,
    AGY_NO_LOGIN_MARKER
  ])

  const discovery = join(home, 'discovery')
  await mkdir(discovery)
  await agyDiscoveryHomeArgs(discovery, join(home, '.gemini'), { env: clean })
  expect(await readdir(join(discovery, 'agy-home', 'antigravity-cli'))).toContain(
    AGY_UNIFIED_SESSION_FLAG
  )

  const fromOrcaHome = join(home, 'discovery-orca-home')
  await mkdir(fromOrcaHome)
  await agyDiscoveryHomeArgs(fromOrcaHome, naming, { env: clean })
  expect(await readdir(join(fromOrcaHome, 'agy-home', 'antigravity-acp'))).toContain(
    AGY_UNIFIED_SESSION_FLAG
  )

  keychain.accounts = new Set()
  const signedOut = join(home, 'discovery-signed-out')
  await mkdir(signedOut)
  await agyDiscoveryHomeArgs(signedOut, join(home, '.gemini'), { env: clean })
  expect(await readdir(join(signedOut, 'agy-home', 'antigravity-cli'))).not.toContain(
    AGY_UNIFIED_SESSION_FLAG
  )
})

it('strips the flag from a slot at rest that holds nothing else of the login', async () => {
  await writeFile(join(folder, AGY_UNIFIED_SESSION_FLAG), '')
  expect(await stripAntigravitySessionSlotDir(folder)).toBe(true)
  expect(await flag()).toBeNull()
})

it('reads which login agy holds once per login when a live session vouched for the sign-in', async () => {
  const input = { env: { HOME: home }, envToDelete: [] }
  noteAntigravityAgySignedIn({ antigravityChatAuth: { method: 'oauth-personal' } })
  expect(await antigravityAgyUnifiedLogin(input)).toBe(true)
  vi.mocked(runProcess).mockClear()
  // Another chat handshake keeps the answer; only a changed login asks again.
  noteAntigravityAgySignedIn({ antigravityChatAuth: { method: 'oauth-personal' } })
  expect(await antigravityAgyUnifiedLogin(input)).toBe(true)
  expect(runProcess).not.toHaveBeenCalled()

  keychain.accounts.add('antigravity')
  noteAgyLoginChanged()
  expect(await antigravityAgyUnifiedLogin(input)).toBe(false)
})
