import { expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aId, fixture, target } from './named-codex-launch-home.test-fixture'
import { encodeJwtPart } from '../runtime-home-service-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'

const original = `${aId}@synthetic.test`
const renamed = 'renamed@synthetic.test'

function login(home: string, email: string, user: string | null, workspace = aId, legacy = false) {
  const payload = encodeJwtPart({
    email,
    'https://api.openai.com/auth': {
      chatgpt_account_id: workspace,
      [legacy ? 'user_id' : 'chatgpt_user_id']: user
    }
  })
  writeFileSync(
    join(home, 'auth.json'),
    JSON.stringify({
      tokens: {
        account_id: workspace,
        id_token: `header.${payload}.`,
        access_token: 'access',
        refresh_token: 'refresh'
      }
    })
  )
}

it('pins a legacy login only after a full match and keeps checking the person across email changes', async () => {
  const { a, store, desktop } = await fixture(false)
  const start = () =>
    desktop.prepareCodexStructuredLaunch({ launchEnv: {}, targetAccount: target(aId) })
  const saved = () => store.getSettings().codexManagedAccounts[0]
  const refused = { reason: 'accountSwitchInProgress' }
  login(a, renamed, 'other')
  await expect(start()).rejects.toMatchObject(refused)
  login(a, original, 'other', 'another-workspace')
  await expect(start()).rejects.toMatchObject(refused)
  expect(saved().chatgptUser?.id).toBeUndefined()
  login(a, original, 'owner', aId, true)
  await expect(start()).resolves.toBe(a)
  expect(saved().chatgptUser?.id).toBe('owner')
  login(a, renamed, 'owner')
  await expect(start()).resolves.toBe(a)
  expect(saved().email).toBe(original)
  for (const [email, user] of [
    [original, 'other'],
    [renamed, 'other'],
    [original, null]
  ] as const) {
    login(a, email, user)
    await expect(start()).rejects.toMatchObject(refused)
  }
  login(a, original, 'owner', 'another-workspace')
  await expect(start()).rejects.toMatchObject(refused)
  expect(saved().chatgptUser?.id).toBe('owner')
})

async function accountFixture() {
  const { a, store, service, system, desktop } = await fixture(false)
  const { CodexAccountService } = await import('../../service')
  const accounts = new CodexAccountService(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements settings reads and writes.
    store as unknown as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the account service only refreshes usage after import.
    { refreshForCodexAccountChange: async () => {} } as unknown as RateLimitService,
    service
  )
  const start = (id = aId) =>
    desktop.prepareCodexStructuredLaunch({ launchEnv: {}, targetAccount: target(id) })
  return { accounts, a, store, system, service, start, desktop }
}

it('records the user on import before any account list read', async () => {
  const { accounts, store, system } = await accountFixture()
  login(system, original, 'owner')
  await accounts.addAccountFromHome(system)
  expect(store.getSettings().codexManagedAccounts.at(-1)?.chatgptUser?.id).toBe('owner')
})

it('learns the owner on an existing account list read before the first named start', async () => {
  const { accounts, a, store } = await accountFixture()
  const saved = () => store.getSettings().codexManagedAccounts[0]
  login(a, renamed, 'other')
  await accounts.listAccounts()
  expect(saved().chatgptUser?.id).toBeUndefined()
  login(a, original, 'owner')
  await accounts.listAccounts()
  expect(saved().chatgptUser?.id).toBe('owner')
  login(a, original, 'other')
  await accounts.listAccounts()
  expect(saved().chatgptUser?.id).toBe('owner')
})

it.each(['folder', 'older build'])(
  'discards the former user after a sign-in through the %s',
  async (source) => {
    const { accounts, a, store, start } = await accountFixture()
    login(a, original, 'owner')
    await accounts.listAccounts()
    login(a, renamed, 'second', 'ws2')
    if (source === 'folder') {
      await accounts.listAccounts()
    } else {
      const [row, ...others] = store.getSettings().codexManagedAccounts
      store.updateSettings({
        codexManagedAccounts: [
          {
            ...row,
            email: renamed,
            workspaceAccountId: 'ws2',
            providerAccountId: 'ws2',
            lastAuthenticatedAt: row.lastAuthenticatedAt + 1
          },
          ...others
        ]
      })
    }
    login(a, original, 'owner', 'ws2')
    await expect(start()).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    login(a, renamed, 'second', 'ws2')
    await expect(start()).resolves.toBe(a)
    login(a, 'updated@synthetic.test', 'second', 'ws2')
    await expect(start()).resolves.toBe(a)
  }
)

it.each(['start', 'list'])(
  'keeps a first start valid when another %s learns the same user',
  async (source) => {
    const { a, accounts, start, desktop } = await accountFixture()
    login(a, original, 'owner')
    if (source === 'list') {
      await expect(
        desktop.prepareCodexStructuredLaunch({
          launchEnv: {},
          targetAccount: target(aId),
          assertHome: async () => {
            await accounts.listAccounts()
          }
        })
      ).resolves.toBe(a)
    } else {
      expect(await Promise.allSettled([start(), start()])).toEqual([
        { status: 'fulfilled', value: a },
        { status: 'fulfilled', value: a }
      ])
    }
  }
)

it('starts a workspace-less import using its email even when the token has a user ID', async () => {
  const { accounts, store, system, start } = await accountFixture()
  login(system, original, 'owner', '')
  await accounts.addAccountFromHome(system)
  const row = store.getSettings().codexManagedAccounts.at(-1)!
  await expect(start(row.id)).resolves.toBe(row.managedHomePath)
  login(row.managedHomePath, renamed, 'owner', '')
  await expect(start(row.id)).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
})

it('keeps an existing user learned while a different account import rolls back', async () => {
  const { a, accounts, service, system, start, store } = await accountFixture()
  const { CodexConfigMirror } = await import('../../managed-homes/codex-config-mirror')
  login(a, original, 'owner')
  login(system, renamed, 'second', 'ws2')
  vi.spyOn(CodexConfigMirror.prototype, 'safeSyncToManagedHomes').mockImplementationOnce(
    async () => {
      await accounts.listAccounts()
    }
  )
  vi.spyOn(service, 'syncForCurrentSelection').mockImplementationOnce(() => {
    throw new Error('runtime sync failed')
  })
  await expect(accounts.addAccountFromHome(system)).rejects.toThrow('runtime sync failed')
  expect(store.getSettings().codexManagedAccounts.map((row) => row.id)).toEqual([aId, 'B'])
  login(a, renamed, 'owner')
  await expect(start()).resolves.toBe(a)
})
