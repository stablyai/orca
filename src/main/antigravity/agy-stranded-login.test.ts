import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { publishStrandedAgyLoginFromSlots } from './agy-stranded-login'
import { stripAntigravitySessionSlotDir } from './antigravity-session-slot-cleanup'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const LOGIN =
  '{"token":{"access_token":"access","refresh_token":"refresh","expiry":"2026-12-08T21:41:23Z"},"auth_method":"oauth-personal"}'

let home: string
let slots: string
const agyLogin = () => join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
const slotLogin = (slot: string) => join(slots, slot, 'antigravity-oauth-token')
const present = (path: string) =>
  stat(path).then(
    () => true,
    () => false
  )

/** agy's keyring fallback: the login written into the chat's own slot. */
async function agyStrandsLoginIn(slot: string): Promise<void> {
  await mkdir(join(slots, slot), { recursive: true })
  await writeFile(slotLogin(slot), LOGIN, { mode: 0o600 })
}

describe.skipIf(process.platform === 'win32')('a login agy moved into a chat slot', () => {
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'agy-stranded-login-'))
    slots = join(home, 'agy-sessions')
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    // `security find-generic-password`: errSecItemNotFound, as after agy deleted the item.
    vi.mocked(runProcess).mockResolvedValue({
      code: 44,
      signal: null,
      stderr: '',
      stdout: '',
      timedOut: false
    })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(home, { recursive: true, force: true })
  })

  it('is published for every agy while its chat runs, and not again after a sign-out', async () => {
    await agyStrandsLoginIn('chat-c')

    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(true)
    expect(await readFile(agyLogin(), 'utf8')).toBe(LOGIN)
    expect(await readFile(slotLogin('chat-c'), 'utf8')).toBe(LOGIN)

    // A new chat's slot gets Orca's copy of it.
    await mkdir(join(slots, 'chat-d'))
    expect(await copyAgyLoginIntoAppDataDir(join(slots, 'chat-d'), home, true)).toBe(true)
    expect(await readFile(slotLogin('chat-d'), 'utf8')).toBe(LOGIN)

    // `agy logout` in a terminal, with both chats still holding the login in their slots.
    await rm(agyLogin())
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await stripAntigravitySessionSlotDir(join(slots, 'chat-d'), home)).toBe(true)
    expect(await present(agyLogin())).toBe(false)
  })

  it('is not published after a sign-out once agy had its keychain item back', async () => {
    await agyStrandsLoginIn('chat-c')
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'present')).toBe(false)

    // `agy logout` in a terminal removed the item another chat had recreated.
    expect(await publishStrandedAgyLoginFromSlots(home, home, 'absent')).toBe(false)
    expect(await present(agyLogin())).toBe(false)
  })

  it('outlives its slot when the chat ends before anything else looked for it', async () => {
    await agyStrandsLoginIn('chat-c')
    // Left by a publish Orca quit in the middle of.
    await writeFile(`${slotLogin('chat-c')}.orca-sharing`, '')

    expect(await stripAntigravitySessionSlotDir(join(slots, 'chat-c'), home)).toBe(true)

    expect(await present(slotLogin('chat-c'))).toBe(false)
    expect(await readFile(agyLogin(), 'utf8')).toBe(LOGIN)
  })
})
