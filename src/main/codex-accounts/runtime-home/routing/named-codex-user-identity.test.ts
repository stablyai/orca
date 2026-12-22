import { expect, it } from 'vitest'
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
  expect(saved().chatgptUserId).toBeUndefined()
  login(a, original, 'owner', aId, true)
  await expect(start()).resolves.toBe(a)
  expect(saved().chatgptUserId).toBe('owner')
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
  expect(saved().chatgptUserId).toBe('owner')
})

async function accountFixture() {
  const { a, store, service, system } = await fixture(false)
  const { CodexAccountService } = await import('../../service')
  const accounts = new CodexAccountService(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements settings reads and writes.
    store as unknown as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the account service only refreshes usage after import.
    { refreshForCodexAccountChange: async () => {} } as unknown as RateLimitService,
    service
  )
  return { accounts, a, store, system }
}

it('records the user on import before any account list read', async () => {
  const { accounts, store, system } = await accountFixture()
  login(system, original, 'owner')
  await accounts.addAccountFromHome(system)
  expect(store.getSettings().codexManagedAccounts.at(-1)?.chatgptUserId).toBe('owner')
})

it('learns the owner on an existing account list read before the first named start', async () => {
  const { accounts, a, store } = await accountFixture()
  const saved = () => store.getSettings().codexManagedAccounts[0]
  login(a, renamed, 'other')
  await accounts.listAccounts()
  expect(saved().chatgptUserId).toBeUndefined()
  login(a, original, 'owner')
  await accounts.listAccounts()
  expect(saved().chatgptUserId).toBe('owner')
  login(a, original, 'other')
  await accounts.listAccounts()
  expect(saved().chatgptUserId).toBe('owner')
})
