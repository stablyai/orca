import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const {
  listGoogleAccounts,
  readGoogleAccount,
  removeGoogleAccount,
  saveGoogleAccount,
  saveGoogleDefaultAccount
} = await import('./google-credential-store')
const { googleAccountsToMove, keepGoogleAccounts } = await import('./google-account-move')

const signIn = (email: string, refreshToken: string) =>
  saveGoogleAccount({
    email,
    client: { clientId: 'id', clientSecret: 'secret' },
    refreshToken,
    accessToken: 'access',
    expiresAt: 1,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt: 1
  })
let root: string
const on = (computer: string) => {
  home.dir = join(root, computer)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'google-account-move-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

// Its "every account" would otherwise open every account of the other computer to it.
it('lets a bot with every account use only those it had, by name', async () => {
  on('old')
  await signIn('ada@gmail.com', 'old')
  await signIn('work@acme.com', 'old')
  await saveGoogleDefaultAccount('work@acme.com')
  const sent = await googleAccountsToMove({ google: true })
  on('new')
  await signIn('ada@gmail.com', 'new')
  await signIn('private@gmail.com', 'new')
  let bot: Pick<Bot, 'google' | 'googleAccounts'> = {}
  const keep = () =>
    keepGoogleAccounts(sent!, bot, async (edit) => {
      bot = { ...bot, ...edit(bot) }
    })
  await keep()
  expect(bot).toEqual({ google: true, googleAccounts: ['work@acme.com', 'ada@gmail.com'] })
  expect((await readGoogleAccount('ada@gmail.com'))?.refreshToken).toBe('new')
  expect((await readGoogleAccount('work@acme.com'))?.refreshToken).toBe('old')
  // The answer got lost, and somebody removed an account here before it is asked again.
  await removeGoogleAccount('work@acme.com')
  await keep()
  expect(await readGoogleAccount('work@acme.com')).toBeNull()
  on('old')
  expect(await listGoogleAccounts()).toHaveLength(2)
})
