import { expect, it } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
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
    { ...store, parts: {} } as unknown as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the account service only refreshes usage after import.
    { refreshForCodexAccountChange: async () => {} } as unknown as RateLimitService,
    service
  )
  const start = (id = aId) =>
    desktop.prepareCodexStructuredLaunch({ launchEnv: {}, targetAccount: target(id) })
  return { accounts, a, store, system, service, start, desktop }
}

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

// A login reported as absent is hidden, with no way back to it while a saved account is in use.
it.each<[string, (home: string) => void, string | undefined]>([
  ['there is none', () => {}, 'none'],
  [
    'its file is half-written',
    (home) => writeFileSync(join(home, 'auth.json'), '{"tok'),
    undefined
  ],
  ['its file cannot be read', (home) => mkdirSync(join(home, 'auth.json')), undefined],
  [
    'Codex keeps it in the keyring',
    (home) => writeFileSync(join(home, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n'),
    undefined
  ]
])('reports the CLI login as absent only when proven: %s', async (_case, arrange, expected) => {
  const { accounts, system } = await accountFixture()
  rmSync(join(system, 'auth.json'))
  arrange(system)
  expect((await accounts.listAccounts()).systemDefault?.authKind).toBe(expected)
})
