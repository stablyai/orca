import { expect, it, vi } from 'vitest'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aId, auth, fixture, read, target } from './named-codex-launch-home.test-fixture'
import { getRuntimeCodexHomePath, testState } from '../runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { structuredAgentLaunchEnv } from '../../../runtime/agent-session/environment/structured-agent-launch-env'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'

it('keeps a Codex copy on the desktop mirror until a managed account is selected', async () => {
  const { desktop, store, b } = await fixture(false)
  const { StructuredAgentAccountHomes } =
    await import('../../../runtime/session-tabs/chat/structured-session-account-home')
  vi.stubEnv('CODEX_HOME', '')
  const agentCopy = 'codex.work'
  store.updateSettings({
    agentWorkspaceTrustEnabled: false,
    activeCodexManagedAccountId: null,
    activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} },
    agentCopies: [
      {
        id: agentCopy,
        name: 'Work',
        agent: 'codex',
        env: { CODEX_HOME: join(testState.fakeHomeDir, 'copy') }
      }
    ]
  })
  const runtimeStore = partialRuntimeStore({ getSettings: store.getSettings })
  const homes = new StructuredAgentAccountHomes({
    requireStore: () => runtimeStore,
    launchEnv: (agent, settings) => structuredAgentLaunchEnv(agent, settings, {}),
    resolveWorktreePath: async () => testState.fakeHomeDir,
    getAccounts: () => ({
      prepareHostAgentLaunch: async () => {},
      getClaudeConfigDirectory: () => null
    }),
    getCodexLaunchPreparer: () => desktop.prepareCodexStructuredLaunch,
    getCodexLaunchHomeReader: () => desktop.resolveCodexStructuredLaunchHome
  })
  const accountHome = { variable: 'CODEX_HOME', path: getRuntimeCodexHomePath() }
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    provider: 'codex',
    agentCopy,
    accountHome
  })
  expect(await homes.prepareForRecord(record, testState.fakeHomeDir)).toMatchObject({
    home: accountHome
  })
  expect(await homes.resolveForRecord(record)).toEqual(accountHome)
  store.updateSettings({
    activeCodexManagedAccountId: 'B',
    activeCodexManagedAccountIdsByRuntime: { host: 'B', wsl: {} }
  })
  expect(await homes.prepareForRecord(record, testState.fakeHomeDir)).toMatchObject({
    home: { variable: 'CODEX_HOME', path: b },
    route: 'managed',
    accountId: 'B'
  })
})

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
