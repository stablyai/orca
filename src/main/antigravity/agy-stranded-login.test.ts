import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import { nativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { agyCredentialPresence } from './agy-credential-presence'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { publishStrandedAgyLoginFromSlots } from './agy-stranded-login'
import { stripAntigravitySessionSlotDir } from './antigravity-session-slot-cleanup'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

// Real file calls, with two places a test can hold one or hear of it.
type FileHooks = {
  beforeReaddir: ((path: string) => Promise<void> | undefined) | null
  afterStat: ((path: string) => void) | null
  /** Orca's data folder, which holds the chat slots. */
  userData: string
}
const files = vi.hoisted((): FileHooks => ({ beforeReaddir: null, afterStat: null, userData: '' }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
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
  return { ...actual, default: { ...actual, readdir, stat }, readdir, stat }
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
    vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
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

  it('is not published by its chat ending while an earlier check has yet to read the slots', async () => {
    await agyStrandsLoginIn('chat-c')
    // A check that saw the keychain item another chat recreated is held at its read of the
    // slots until the chat's cleanup has looked at its own slot and asked for its turn.
    let readSlots = (): void => {}
    const held = new Promise<void>((resolve) => {
      readSlots = resolve
    })
    files.beforeReaddir = (path) => (path === slots ? held : undefined)
    files.afterStat = (path) => {
      if (path === `${slotLogin('chat-c')}.orca-empty`) {
        files.afterStat = null
        setImmediate(readSlots)
      }
    }
    keychainItem = true
    expect(await agyCredentialPresence(home)).toBe('present')

    // `agy logout` in a terminal, then the chat ends.
    keychainItem = false
    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)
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

  it('is not published after a sign-out once agy had its login in its own token file', async () => {
    await agyStrandsLoginIn('chat-c')
    // A terminal agy's own fallback wrote the login where every agy reads it.
    await writeFile(agyLogin(), LOGIN, { mode: 0o600 })
    expect(await agyCredentialPresence(home)).toBe('present')

    // `agy logout` in a terminal.
    await rm(agyLogin())
    expect(await agyCredentialPresence(home)).toBe('absent')
    expect(await present(agyLogin())).toBe(false)
  })

  it('does not override the login agy has from `agy login` since', async () => {
    await agyStrandsLoginIn('chat-c')
    await writeFile(unifiedFlag(), '')
    unifiedItem = true

    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })

  it('is left alone where its chat ran on the `agy login` login', async () => {
    await writeFile(unifiedFlag(), '')
    unifiedItem = true
    await agyStrandsLoginIn('chat-c')
    // Whatever that agy wrote, with both keychain logins gone and agy back on its legacy one.
    unifiedItem = false
    await rm(unifiedFlag())

    expect(await agyCredentialPresence(home)).toBe('absent')
    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })

  it('is told apart from a copy an earlier Orca left in a slot', async () => {
    await mkdir(slotDir('chat-b'), { recursive: true })
    await writeFile(slotLogin('chat-b'), LOGIN, { mode: 0o600 })

    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await stripAntigravitySessionSlotDir(slotDir('chat-b'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })

  it('is published by a later check when the first could not write it', async () => {
    await agyStrandsLoginIn('chat-c')
    // Nothing can be written under a file.
    await rm(join(home, '.gemini'), { recursive: true })
    await writeFile(join(home, '.gemini'), '')
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)

    await rm(join(home, '.gemini'))
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
    expect(await copyAgyLoginIntoAppDataDir(slotDir('chat-c'), home, true)).toBe(true)
    expect(await readFile(agyLogin(), 'utf8')).toBe(LOGIN)
  })

  it('outlives its slot when the chat ends before anything else looked for it', async () => {
    await agyStrandsLoginIn('chat-c')

    expect(await stripAntigravitySessionSlotDir(slotDir('chat-c'), home)).toBe(true)

    expect(await present(slotLogin('chat-c'))).toBe(false)
    expect(await readFile(agyLogin(), 'utf8')).toBe(LOGIN)
  })
})
