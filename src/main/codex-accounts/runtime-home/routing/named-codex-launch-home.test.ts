import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../../persistence/loading-store/store'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  getRuntimeCodexAuthPath,
  getSharedRuntimeAuthProvenancePath,
  getSystemCodexHomePath,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

vi.mock('electron', () => ({ app: { getPath: () => testState.userDataDir } }))
vi.mock(import('node:os'), async (original) => ({
  ...(await original()),
  homedir: () => testState.fakeHomeDir
}))
beforeEach(() => {
  setupRuntimeHomeTest()
  vi.stubEnv('HOME', testState.fakeHomeDir)
  vi.stubEnv('CODEX_HOME', '')
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
})
afterEach(() => {
  vi.doUnmock('../../../startup/main-process-state')
  vi.doUnmock('../../../providers/accounts/provider-account-services')
  vi.restoreAllMocks()
  teardownRuntimeHomeTest()
})

const aId = 'account-a-with-a-long-directory-name-for-the-managed-socket-guard'
const target = (accountId: string | null) => ({ accountId, current: () => true })
const auth = (id: string) => createCodexAuthJson(`${id}@synthetic.test`, id, 'test')
const read = (path: string) => readFileSync(path, 'utf8')
async function fixture(shared: boolean) {
  const system = getSystemCodexHomePath()
  writeFileSync(
    join(system, 'auth.json'),
    JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'synthetic' })
  )
  writeFileSync(join(system, 'config.toml'), 'model = "synthetic"\n')
  mkdirSync(join(system, 'rules'), { recursive: true })
  writeFileSync(join(system, 'rules', 'global.rules'), 'synthetic rule')
  const rows = [aId, 'B'].map((id) =>
    createCodexAccountRecord(
      id,
      `${id}@synthetic.test`,
      id,
      createManagedAuth(testState.userDataDir, id, auth(id))
    )
  )
  const store = createStore(
    createSettings({
      codexShareHistoryAcrossAccounts: shared,
      codexManagedAccounts: rows,
      activeCodexManagedAccountId: 'B',
      activeCodexManagedAccountIdsByRuntime: { host: 'B', wsl: {} }
    })
  )
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings are used by this service.
  const hostStore = store as unknown as Store
  const service = new CodexRuntimeHomeService(hostStore)
  const [a, b] = rows.map((row) => row.managedHomePath)
  await service.prepareAccountHistory(b, { forLaunch: true })
  vi.doMock('../../../startup/main-process-state', () => ({
    mainProcessState: { core: { codexRuntimeHome: service }, store }
  }))
  vi.doMock('../../../providers/accounts/provider-account-services', () => ({
    createProviderAccountServices: () => ({ codexRuntimeHome: service })
  }))
  const { codexStructuredLaunchHomeResolvers: desktop } =
    await import('../../../startup/agent-accounts/codex-launch-preparation')
  const { createOrcadAccountServices } =
    await import('../../../orcad/account-launch/orcad-account-services')
  const orcad = (client: string | null, wsl = false) =>
    createOrcadAccountServices({
      store: hostStore,
      setClaudeStatusLineListener: () => {},
      registerCleanup: () => {},
      isWslHost: () => wsl,
      clientCodexHomes: { readLaunchHome: () => client, selectLaunchHome: () => client }
    })
  return { a, b, system, store, service, desktop, orcad }
}

it.each([false, true])(
  'prepares only the requested home on desktop and orcad (shared=%s)',
  async (shared) => {
    const { a, b, system, store, desktop, orcad } = await fixture(shared)
    const input = { launchEnv: {}, targetAccount: target(aId), pollWindowsSandboxMarker: false }
    const unchanged = () => [
      store.getSettings().activeCodexManagedAccountIdsByRuntime?.host,
      ...[
        join(b, 'auth.json'),
        join(b, 'config.toml'),
        join(system, 'auth.json'),
        getRuntimeCodexAuthPath(),
        getSharedRuntimeAuthProvenancePath()
      ].map((path) => (existsSync(path) ? read(path) : null))
    ]
    if (!shared) {
      mkdirSync(join(a, 'sessions'), { recursive: true })
      writeFileSync(join(a, 'sessions', 'private.jsonl'), 'private')
    }
    const before = unchanged()
    expect(before[0]).toBe('B')
    expect(await desktop.prepareCodexStructuredLaunch(input)).toBe(a)
    const config = join(a, 'config.toml')
    expect(read(config)).toContain('model = "synthetic"')
    if (process.platform !== 'win32') {
      expect(read(config)).toContain('daemon_auto_start = false')
    }
    expect(read(join(a, 'rules', '_orca-global-global.rules'))).toBe('synthetic rule')
    if (shared) {
      expect(realpathSync(join(a, 'sessions'))).toBe(realpathSync(join(system, 'sessions')))
    } else {
      expect(realpathSync(join(a, 'sessions'))).toBe(join(realpathSync(a), 'sessions'))
      expect(read(join(a, 'sessions', 'private.jsonl'))).toBe('private')
      expect(existsSync(join(system, 'sessions', 'private.jsonl'))).toBe(false)
    }
    const remote = orcad(null)!.runtimeDeps
    expect(await remote.prepareCodexStructuredLaunch(input)).toBe(a)
    const systemInput = {
      ...input,
      launchEnv: {
        CODEX_HOME: system,
        HOME: testState.fakeHomeDir,
        USERPROFILE: testState.fakeHomeDir
      },
      targetAccount: target(null)
    }
    await expect(
      desktop.prepareCodexStructuredLaunch({ ...systemInput, launchEnv: { CODEX_HOME: b } })
    ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    expect(await desktop.prepareCodexStructuredLaunch(systemInput)).toBeNull()
    expect(await remote.prepareCodexStructuredLaunch(systemInput)).toBeNull()
    expect(read(join(system, 'config.toml'))).not.toContain('daemon_auto_start')
    expect(orcad(null, true)).toBeNull()
    const pushed = orcad(b)!.runtimeDeps
    await expect(pushed.prepareCodexStructuredLaunch(input)).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
    expect(await pushed.prepareCodexStructuredLaunch({ launchEnv: {} })).toBe(b)
    expect(unchanged()).toEqual(before)
    const { codexReplayAccount, fencedCodexLaunchPreparer } =
      await import('../../../codex/structured/launch/codex-structured-launch-account')
    const replay = fencedCodexLaunchPreparer(
      desktop.prepareCodexStructuredLaunch,
      await codexReplayAccount({ codexHome: a })
    )!
    const stamp = () => statSync(config, { bigint: true }).ctimeNs
    const prior = stamp()
    writeFileSync(join(system, 'rules', 'global.rules'), 'changed')
    expect(await replay(input)).toBe(a)
    expect(stamp()).toBe(prior)
    expect(read(join(a, 'rules', '_orca-global-global.rules'))).toBe('synthetic rule')
    writeFileSync(config, 'model = "changed"\n')
    await expect(replay(input)).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
  }
)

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
