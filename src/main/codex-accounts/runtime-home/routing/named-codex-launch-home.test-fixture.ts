import { afterEach, beforeEach, vi } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../../persistence/loading-store/store'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  getSystemCodexHomePath,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

// Run hook effects under the fixture's homedir instead of the worker's inherited home.
vi.mock(
  '../../../codex/trust/project-trust/codex-project-trust-worker-client',
  async (original) => ({
    ...(await original<object>()),
    runCodexHookPassOnTrustWorker: (
      await import('../../../codex/hooks/installation/codex-hook-pass-worker')
    ).runCodexHookPassRequest
  })
)

vi.mock('electron', () => ({ app: { getPath: () => testState.userDataDir } }))
vi.mock(import('node:os'), async (original) => ({
  ...(await original()),
  homedir: () => testState.fakeHomeDir
}))
beforeEach(() => {
  setupRuntimeHomeTest()
  vi.stubEnv('HOME', testState.fakeHomeDir)
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('OPENAI_') || key.startsWith('CODEX_')) {
      vi.stubEnv(key, undefined)
    }
  }
  vi.stubEnv('CODEX_HOME', '')
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
})
afterEach(() => {
  vi.doUnmock('../../../startup/main-process-state')
  vi.doUnmock('../../../providers/accounts/provider-account-services')
  vi.restoreAllMocks()
  teardownRuntimeHomeTest()
})

export const aId = 'account-a-with-a-long-directory-name-for-the-managed-socket-guard'
export const target = (accountId: string | null) => ({ accountId, current: () => true })
export const auth = (id: string) => createCodexAuthJson(`${id}@synthetic.test`, id, 'test')
export const read = (path: string) => readFileSync(path, 'utf8')
export async function fixture(shared: boolean) {
  const system = getSystemCodexHomePath()
  writeFileSync(join(system, 'auth.json'), auth('system'))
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
