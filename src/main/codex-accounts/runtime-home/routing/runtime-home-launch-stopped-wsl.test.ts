// Second line of defence: main's spawn hold runs before this Codex home prep; if a passive restore
// still reaches it, the prep must not run wsl.exe in a stopped distro (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../../persistence/loading-store/store'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

const getWslHomeAsync = vi.fn(async (_distro: string) => null)

vi.mock('electron', () => ({ app: { getPath: () => testState.userDataDir } }))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))
vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getWslHomeAsync: (distro: string) => getWslHomeAsync(distro)
}))

const platform = process.platform

beforeEach(() => {
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  setupRuntimeHomeTest()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  teardownRuntimeHomeTest()
})

it("never probes a stopped distro's home or drains its auth for a passive restore's spawn", async () => {
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  // The harness resets modules, so the gate must come from the service's own module graph.
  const { runAsWslLaunchUserAct } = await import('../../../wsl/discovery/wsl-background-exec-gate')
  const drain = vi.fn(async () => {})
  class ObservedService extends CodexRuntimeHomeService {
    protected override startLegacyWslAuthDrain(): Promise<void> {
      return drain()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only getSettings and updateSettings, which the double implements.
  const service = new ObservedService(createStore(createSettings({})) as unknown as Store)

  // The spawn's host env runs its Codex home prep this way (resolvePtySpawnHostEnv).
  await runAsWslLaunchUserAct({ isWsl: true, passiveRestore: true, distro: 'Ubuntu' }, () =>
    service.prepareForCodexLaunchAsync({ runtime: 'wsl', wslDistro: 'Ubuntu' })
  )

  expect(getWslHomeAsync).not.toHaveBeenCalled()
  expect(drain).not.toHaveBeenCalled()
})
