import { expect, it } from 'vitest'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aId, auth, fixture, read, target } from './named-codex-launch-home.test-fixture'

it('refuses a lost attempt, a replaced login, a foreign marker and a missing home without falling back', async () => {
  const { a, b, desktop, store } = await fixture(false)
  const input = { launchEnv: {}, targetAccount: target(aId) }
  const refused = { reason: 'accountSwitchInProgress' }
  let current = true
  await expect(
    desktop.prepareCodexStructuredLaunch({
      ...input,
      targetAccount: { accountId: aId, current: () => current },
      assertHome: async () => {
        current = false
      }
    })
  ).rejects.toMatchObject(refused)
  await expect(
    desktop.prepareCodexStructuredLaunch({
      ...input,
      assertHome: async () => {
        writeFileSync(join(a, 'auth.json'), auth('B'))
      }
    })
  ).rejects.toMatchObject(refused)
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject(refused)
  writeFileSync(join(a, 'auth.json'), auth(aId))
  writeFileSync(join(a, '.orca-managed-home'), 'B\n')
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject(refused)
  renameSync(a, `${a}-gone`)
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject(refused)
  expect(store.getSettings().activeCodexManagedAccountId).toBe('B')
  expect(read(join(b, 'auth.json'))).toBe(auth('B'))
})

it.each(['apikey', undefined])(
  'rejects leftover tokens behind an API key (mode=%s)',
  async (auth_mode) => {
    const { a, desktop } = await fixture(false)
    const mixed = { ...JSON.parse(auth(aId)), auth_mode, OPENAI_API_KEY: 'synthetic' }
    writeFileSync(join(a, 'auth.json'), JSON.stringify(mixed))
    const input = { launchEnv: {}, targetAccount: target(aId) }
    await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
  }
)

it.each([
  ['env', 'CODEX_ACCESS_TOKEN'],
  ['env', 'OPENAI_FEDERATION_RULE_ID'],
  ['env', 'OPENAI_IDENTITY_TOKEN_FILE'],
  ['env', 'OPENAI_IDENTITY_TOKEN_SOURCE'],
  ['env', 'OPENAI_SPIFFE_AUDIENCE'],
  ['env', 'OPENAI_SPIFFE_ID'],
  ['.env', 'CODEX_ACCESS_TOKEN=synthetic'],
  ['.env', 'export OPENAI_IDENTITY_TOKEN_FILE=synthetic'],
  ['system', 'cli_auth_credentials_store = "keyring"'],
  ['system', 'model_provider = "custom"'],
  ['config.toml', 'cli_auth_credentials_store = "auto"'],
  ['config.toml', 'cli_auth_credentials_store = "ephemeral"'],
  ['config.toml', 'model_provider = "custom"']
])('refuses outside credentials from %s (%s)', async (source, value) => {
  const { a, system, desktop } = await fixture(false)
  const launchEnv = source === 'env' ? { [value]: 'synthetic' } : {}
  if (source !== 'env') {
    const path = source === 'system' ? join(system, 'config.toml') : join(a, source)
    writeFileSync(path, value)
  }
  await expect(
    desktop.prepareCodexStructuredLaunch({ launchEnv, targetAccount: target(aId) })
  ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
})
