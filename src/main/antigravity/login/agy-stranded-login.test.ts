import * as selection from '../accounts/agy-account-selection'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { credential, harness } from '../accounts/native-account-test-fixtures'
import { agyCredentialPresence } from './agy-credential-presence'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { publishStrandedAgyLoginFromSlots } from './agy-stranded-login'
import {
  deleteAntigravitySessionSlotDir,
  stripAntigravitySessionSlotDir
} from '../sessions/antigravity-session-slot-cleanup'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

// Real file calls, with two places a test can hold one or hear of it.
type FileHooks = {
  beforeReaddir: ((path: string) => Promise<void> | undefined) | null
  afterStat: ((path: string) => void) | null
  /** Orca's data folder, which holds the chat slots. */
  userData: string
}
const files = vi.hoisted((): FileHooks => ({ beforeReaddir: null, afterStat: null, userData: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => files.userData
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const readdir = async (...args: Parameters<typeof actual.readdir>) => {
    await files.beforeReaddir?.(String(args[0]))
    return actual.readdir(...args)
  }
  const stat = async (...args: Parameters<typeof actual.stat>) => {
    try {
      return await actual.stat(...args)
    } finally {
      files.afterStat?.(String(args[0]))
    }
  }
  return { ...actual, default: { ...actual, readdir, stat }, readdir, stat, rm: vi.fn(actual.rm) }
})

const LOGIN =
  '{"token":{"access_token":"access","refresh_token":"refresh","expiry":"2026-12-08T21:41:23Z"},"auth_method":"oauth-personal"}'

let home: string
/** Whether agy's keychain item exists: gone after its fallback, and after `agy logout`. */
let keychainItem = false
/** Whether the login `agy login` keeps under its own keychain account exists. */
let unifiedItem = false
let slots: string
const agyLogin = () => join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
/** Where agy on a keychain host records that it reads its unified login. */
const unifiedFlag = () => join(home, '.gemini', 'antigravity-unified-session')
const slotDir = (chat: string) => join(slots, nativeChatScratchFolderName(chat))
const slotLogin = (chat: string) => join(slotDir(chat), 'antigravity-oauth-token')
const present = (path: string) =>
  stat(path).then(
    () => true,
    () => false
  )

/** A chat Orca starts with agy's login in the keychain, so with no login file in its slot. */
async function startChat(chat: string): Promise<void> {
  await mkdir(slotDir(chat), { recursive: true })
  expect(await copyAgyLoginIntoAppDataDir(slotDir(chat), home, true)).toBe(true)
}

/** agy's keyring fallback in that chat: the login written into the chat's own slot. */
async function agyStrandsLoginIn(chat: string): Promise<void> {
  await startChat(chat)
  await writeFile(slotLogin(chat), LOGIN, { mode: 0o600 })
}

describe.skipIf(process.platform === 'win32')('a login agy moved into a chat slot', () => {
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'agy-stranded-login-'))
    slots = join(home, 'agy-sessions')
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    // agy keeps its login in a file, not the keychain, in a remote session.
    for (const name of [
      'SSH_TTY',
      'SSH_CLIENT',
      'SSH_CONNECTION',
      'WSL_DISTRO_NAME',
      'WSL_INTEROP'
    ]) {
      vi.stubEnv(name, '')
    }
    files.userData = home
    keychainItem = false
    unifiedItem = false
    // `security find-generic-password` on agy's item, then `osascript` on its keychain's lock.
    vi.mocked(runProcess).mockImplementation(async ({ program, args }) => ({
      signal: null,
      stderr: '',
      timedOut: false,
      ...(program === '/usr/bin/osascript'
        ? { code: 0, stdout: 'unlocked\n' }
        : (args?.includes('antigravity-unified') ? unifiedItem : keychainItem)
          ? { code: 0, stdout: 'keychain: "/Users/someone/Library/Keychains/login.keychain-db"\n' }
          : { code: 44, stdout: '' })
    }))
  })
  afterEach(async () => {
    files.beforeReaddir = null
    files.afterStat = null
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await rm(home, { recursive: true, force: true })
  })

  it('rescues the only computer login before switching a chat to a saved account', async () => {
    const profile = join(home, 'profile')
    const app = join(profile, 'antigravity-cli')
    const saved = LOGIN.replace('access"', 'saved"')
    await mkdir(app, { recursive: true, mode: 0o700 })
    await writeFile(join(app, 'antigravity-oauth-token'), saved, { mode: 0o600 })
    await agyStrandsLoginIn('chat')
    await chmod(slotDir('chat'), 0o700)
    const move = () => copyAgyLoginIntoAppDataDir(slotDir('chat'), home, true, {}, profile)
    denyKeychain()
    expect(await move()).toBe(true)
    expect(await present(agyLogin())).toBe(false)
    expect(await readFile(slotLogin('chat'), 'utf8')).toBe(saved)
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(true)
    expect(await readFile(agyLogin(), 'utf8')).toBe(LOGIN)
  })

  function denyKeychain(timedOut = false): void {
    vi.mocked(runProcess).mockResolvedValueOnce({
      code: 36,
      signal: null,
      timedOut,
      stdout: '',
      stderr: ''
    })
  }

  it('deletes the conversation even if removing a disposable login fails once', async () => {
    const folder = slotDir('chat-c')
    await mkdir(join(folder, 'conversations'), { recursive: true })
    await writeFile(slotLogin('chat-c'), LOGIN, { mode: 0o600 })
    vi.mocked(rm).mockRejectedValueOnce(new Error('busy login file'))
    await deleteAntigravitySessionSlotDir(folder, home)
    expect(await present(folder)).toBe(false)
  })

  it('reports the removed account even if clearing its recovery marker fails', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    await startChat('chat-c')
    await writeFile(slotLogin('chat-c'), credential('a'), { mode: 0o600 })
    h.setNative(credential('b', 2))
    vi.mocked(rm).mockRejectedValueOnce(new Error('busy marker'))
    const state = await h.service.removeAccount(id)
    expect(state.accounts.some((account) => account.id === id)).toBe(false)
    expect(h.getVault().accounts.some((account) => account.id === id)).toBe(false)
  })

  it.each(['strip', 'delete'])(
    'keeps the only login on %s until recovery succeeds',
    async (action) => {
      await agyStrandsLoginIn('chat-c')
      const folder = slotDir('chat-c')
      denyKeychain(action === 'delete')
      if (action === 'strip') {
        expect(await stripAntigravitySessionSlotDir(folder, home)).toBe(false)
      } else {
        await mkdir(join(folder, 'conversations'))
        await deleteAntigravitySessionSlotDir(folder, home)
        expect(await present(join(folder, 'conversations'))).toBe(false)
      }
      expect(await present(agyLogin())).toBe(false)
      expect(await present(slotLogin('chat-c'))).toBe(true)
      await deleteAntigravitySessionSlotDir(folder, home)
      expect((await readFile(agyLogin(), 'utf8')) === LOGIN).toBe(true)
      expect(await present(folder)).toBe(false)
    }
  )

  it('blocks a start when the host login folder is unreadable after moving the login aside', async () => {
    await agyStrandsLoginIn('chat-c')
    const hostFolder = join(home, '.gemini', 'antigravity-cli')
    await rm(hostFolder, { recursive: true })
    await writeFile(hostFolder, '')
    denyKeychain()

    const result = await copyAgyLoginIntoAppDataDir(slotDir('chat-c'), home, true)
    expect(await present(slotLogin('chat-c'))).toBe(false)
    expect(await readdir(slots)).toHaveLength(2)
    expect(result).toBe('pending')
  })

  it.each(['resume', 'API key', 'incomplete login'])(
    'allows %s without losing a pending login',
    async (scenario) => {
      await agyStrandsLoginIn('chat-c')
      const folder = slotDir('chat-c')
      const contents = scenario === 'incomplete login' ? '{' : LOGIN
      if (contents !== LOGIN) {
        await writeFile(slotLogin('chat-c'), contents)
      } else {
        denyKeychain()
      }
      expect(await copyAgyLoginIntoAppDataDir(folder, home, scenario !== 'API key')).toBe(true)
      expect(await present(slotLogin('chat-c'))).toBe(false)
      const saved = (await readdir(slots)).filter((name) => join(slots, name) !== folder)
      expect(saved).toHaveLength(1)
      const file = join(slots, saved[0], 'antigravity-oauth-token')
      expect((await readFile(file, 'utf8')) === contents).toBe(true)
      if (contents === LOGIN) {
        expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(true)
        expect((await readFile(agyLogin(), 'utf8')) === LOGIN).toBe(true)
      }
    }
  )

  it('does not recover a deferred login after its account is removed', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    await startChat('chat-c')
    await writeFile(slotLogin('chat-c'), credential('a'), { mode: 0o600 })
    denyKeychain()
    await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)
    expect(await present(slotLogin('chat-c'))).toBe(true)
    h.setNative(credential('b', 2))
    await h.service.removeAccount(id)
    await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)
    expect(await present(slotLogin('chat-c'))).toBe(false)
    expect(await present(agyLogin())).toBe(false)
  })

  it('never restores over another login acquired during the slot scan', async () => {
    await agyStrandsLoginIn('a')
    files.beforeReaddir = () => {
      keychainItem = true
      return undefined
    }
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await present(agyLogin())).toBe(false)
    keychainItem = false
    files.beforeReaddir = null
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    await agyStrandsLoginIn('b')
    const other = LOGIN.replace('access"', 'other"')
    await writeFile(agyLogin(), other, { mode: 0o600 })
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await readFile(agyLogin(), 'utf8')).toBe(other)
  })

  it('blocks a return to the computer login while its file is partial or unreadable', async () => {
    vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
    const slot = slotDir('return')
    await mkdir(slot, { recursive: true })
    await writeFile(slotLogin('return'), LOGIN)
    const move = () =>
      copyAgyLoginIntoAppDataDir(slot, home, true, { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' })
    await writeFile(agyLogin(), '{')
    expect(await move()).toBe('pending')
    await rm(agyLogin())
    await mkdir(agyLogin())
    expect(await move()).toBe('pending')
  })

  it('is published for every agy while its chat runs, and not again after a sign-out', async () => {
    await startChat('chat-d')
    await agyStrandsLoginIn('chat-c')

    // Orca's sign-in check, as at the next chat start: two at once.
    expect(await Promise.all([agyCredentialPresence(home), agyCredentialPresence(home)])).toEqual([
      'present',
      'present'
    ])
    expect(await readFile(agyLogin(), 'utf8')).toBe(LOGIN)
    expect(await readFile(slotLogin('chat-c'), 'utf8')).toBe(LOGIN)

    // The other chat's slot gets Orca's copy of it on its next start.
    await startChat('chat-d')
    expect(await readFile(slotLogin('chat-d'), 'utf8')).toBe(LOGIN)

    // `agy logout` in a terminal, with both chats still holding the login in their slots.
    await rm(agyLogin())
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await stripAntigravitySessionSlotDir(slotDir('chat-d'), home)).toBe(true)
    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })

  it('is not published after a sign-out once agy had its keychain item back', async () => {
    await startChat('chat-c')
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'present')).toBe(false)
    // Stranded, and the item recreated by another chat, moments after that check.
    await writeFile(slotLogin('chat-c'), LOGIN, { mode: 0o600 })
    const seen = publishStrandedAgyLoginFromSlots(home, home, 'present')

    // `agy logout` in a terminal removed the item before that check had read the slots.
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await seen).toBe(false)
    expect(await present(agyLogin())).toBe(false)
  })

  it('is not published when its chat was left running across a sign-out', async () => {
    // Signed out a moment ago, then signed in.
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    await startChat('chat-c')
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'present')).toBe(false)
    // `agy logout` in a terminal, seen by Orca before the chat's agy next refreshes its login.
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    await writeFile(slotLogin('chat-c'), LOGIN, { mode: 0o600 })

    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })

  it('does not override the login agy has from `agy login` since', async () => {
    await agyStrandsLoginIn('chat-c')
    await writeFile(unifiedFlag(), '')
    unifiedItem = true

    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })
})
