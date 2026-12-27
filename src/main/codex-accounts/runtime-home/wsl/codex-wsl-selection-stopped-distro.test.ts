import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

const wsl = vi.hoisted((): { running: string[]; run: Mock } => ({ running: [], run: vi.fn() }))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getWslHome: () => String.raw`\\wsl.localhost\Ubuntu\home\made-up`,
  listRunningWslDistrosAsync: async (options: object) =>
    (await import('../../../wsl/discovery/wsl-running-distro-cache')).resolveRunningWslDistros(
      async () => wsl.running,
      options
    )
}))
vi.mock('../../../wsl/execution/wsl-runner', () => ({ runWslProcess: wsl.run }))

const platform = process.platform
beforeEach(() => {
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  setupRuntimeHomeTest()
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  teardownRuntimeHomeTest()
})

it('never starts a stopped distro to follow a Codex account selected for it', async () => {
  wsl.run.mockResolvedValue({ code: 20, stdout: '', stderr: '', timedOut: false })
  // After the harness reset the modules, so that both share one running list.
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  const { listRunningWslDistrosAsync } = await import('../../../wsl/discovery/distro-catalog')
  const store = createStore(createSettings({}))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only getSettings and updateSettings, which the double implements.
  const service = new CodexRuntimeHomeService(store as never)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  service.syncForCurrentSelection({ runtime: 'wsl', wslDistro: 'Ubuntu' })
  await listRunningWslDistrosAsync()
  await vi.dynamicImportSettled()
  expect(wsl.run).not.toHaveBeenCalled()

  wsl.running = ['Ubuntu']
  await listRunningWslDistrosAsync()
  await vi.waitFor(() => expect(wsl.run).toHaveBeenCalled(), 10_000)
})
