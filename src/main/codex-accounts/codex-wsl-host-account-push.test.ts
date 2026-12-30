import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { noteLocalWslTerminalSpawn } from '../ipc/pty/spawn/spawn-wsl-distro-notes'
import { pushHostAccounts } from '../ipc/wsl/wsl-host-desktop-settings-push'
import { Store } from '../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence/persistence-test-harness'
import { mainProcessState } from '../startup/main-process-state'
import { installWslOrcadAccountShim } from '../startup/wsl-startup/wsl-orcad-account-env-wiring'
import * as telemetry from '../telemetry/client'
import type * as TransportRouting from '../runtime/environments/requests/runtime-environment-transport-routing'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { rememberWslHome } from '../wsl/discovery/wsl-home-cache'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import type { WslSpec } from '../wsl/execution/wsl-runner'
import {
  getWslOrcadAccountEnvDependencies,
  installWslOrcadAccountEnvDependencies
} from '../wsl/orcad/wsl-orcad-account-env'
import { HOST_ACCOUNT_LAUNCH_ENV_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { WslDistroStoppedError } from '../wsl/filesystem/wsl-unc-access-gate'
import { registerWslOrcadHostEnvironment } from '../wsl/orcad/wsl-orcad-host-environments'
import { pushWslOrcadHostAccountEnv } from '../wsl/orcad/wsl-orcad-host-account-push'
import { LEGACY_HOME_ABSENT_EXIT } from './legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain-exit-codes'
import { INSPECT_LEGACY_AUTH_SCRIPT } from './legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain-scripts'
import { CodexRuntimeHomeService } from './runtime-home-service'

const wsl = vi.hoisted((): { running: string[]; run: Mock; helper: Mock; host: Mock } => ({
  host: vi.fn(),
  running: [],
  run: vi.fn(),
  helper: vi.fn()
}))
vi.mock('electron', () => ({ app: {}, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) =>
    resolveRunningWslDistros(async () => wsl.running, options)
}))
vi.mock(
  '../runtime/environments/requests/runtime-environment-transport-routing',
  async (importOriginal) => ({
    ...(await importOriginal<typeof TransportRouting>()),
    callRuntimeEnvironment: (_path: string, _id: string, method: string) => wsl.host(method)
  })
)
vi.mock('../wsl/execution/wsl-runner', () => ({ runWslProcess: wsl.run }))
vi.mock('../wsl/execution/wsl-guest-node-helper', () => ({ runWslGuestNodeHelper: wsl.helper }))

const platform = process.platform
let folder: string

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-made-up-codex-'))
  vi.stubEnv('HOME', folder)
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_USER_DATA_PATH', folder)
  installFakeAppEnvironment({ getPath: () => folder })
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
  mainProcessState.core.codexRuntimeHome = null
  installWslOrcadAccountEnvDependencies(null)
  await closeTestStores()
  rmSync(folder, { recursive: true, force: true })
})

it.skipIf(platform === 'win32').each([
  ['the old login is moved', 1],
  ['its history is linked', 1],
  ['its settings are copied', 1],
  // The last command of the second copy (one for its terminals): no other check follows it.
  ['its settings are copied', 4]
])(
  'gives a host its Codex account later when the distro stops while %s (command %i)',
  async (stopsWhile, command) => {
    const distro = `made-up-${stopsWhile.replaceAll(' ', '-')}-${command}`
    const accountHome = '/home/dev/.local/share/orca/codex-accounts/a/home'
    const store = createSqliteTestStore(Store, { dataFile: join(folder, 'orca-data.json') })
    mainProcessState.core.codexRuntimeHome = new CodexRuntimeHomeService(store)
    store.updateSettings({
      codexManagedAccounts: [
        {
          id: 'a',
          email: 'a@example.invalid',
          managedHomePath: `\\\\wsl.localhost\\${distro}${accountHome.replaceAll('/', '\\')}`,
          managedHomeRuntime: 'wsl',
          wslDistro: distro,
          wslLinuxHomePath: accountHome,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { [distro.toLowerCase()]: 'a' } }
    })
    rememberWslHome(distro, `\\\\wsl.localhost\\${distro}\\home\\dev`)
    installWslOrcadAccountShim(store)
    Object.defineProperty(process, 'platform', { value: 'win32' })

    wsl.running = [distro]
    const stopped = vi.fn()
    const startedStopped = vi.fn()
    let left = command
    const runs = (step: string) => {
      if (!wsl.running.length) {
        startedStopped(step)
      }
      if (step === stopsWhile && --left === 0) {
        stopped()
        wsl.running = []
      }
    }
    wsl.run.mockReset().mockImplementation(async (spec: WslSpec) => {
      runs('the old login is moved')
      const code = spec.script === INSPECT_LEGACY_AUTH_SCRIPT ? LEGACY_HOME_ABSENT_EXIT : 0
      return { code, stdout: '', stderr: '', timedOut: false }
    })
    wsl.helper.mockReset().mockImplementation(async ({ helperArgs, requireRunning }) => {
      const step = helperArgs[0] === 'sync' ? 'its settings are copied' : 'its history is linked'
      for (const _ of ['install', 'run']) {
        await requireRunning?.()
        runs(step)
      }
      return ''
    })
    const call = vi.fn(async (_method: string, _params: unknown) => {
      return { id: 'made-up', ok: true as const, result: null, _meta: { runtimeId: 'made-up' } }
    })
    await pushWslOrcadHostAccountEnv(
      { environmentId: distro, distro, hostSupports: async () => 'supported', call },
      {
        ...getWslOrcadAccountEnvDependencies()!,
        prepareClaudeLaunch: async () => ({ configDir: '', envPatch: {}, provenance: 'made-up' })
      }
    )
    expect(stopped).toHaveBeenCalled()
    expect(startedStopped).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()

    wsl.running = [distro]
    noteLocalWslTerminalSpawn({
      ptyId: 'made-up-pty',
      wslDistro: distro,
      reattach: false,
      spawnStartedAt: performance.now(),
      connectionId: null,
      shellOverride: 'wsl.exe',
      cwd: undefined
    })
    await vi.waitFor(() => expect(call).toHaveBeenCalled(), 10_000)
    expect(call.mock.calls[0]?.[1]).toMatchObject({ terminal: { CODEX_HOME: accountHome } })
  }
)

// Race: a retry, a set-aside delivery or a newer push must not add or misreport an outcome.
it('reports how a ready host delivery ended once, with its real delay or its reason', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const track = vi.spyOn(telemetry, 'track').mockReturnValue(true)
  const prepareClaudeLaunch = vi.fn(async () => ({
    configDir: '',
    envPatch: {},
    provenance: 'made-up'
  }))
  installWslOrcadAccountEnvDependencies({
    prepareClaudeLaunch,
    claudeTerminalEnv: () => ({}),
    prepareCodexHome: async () => null,
    managedAccountSelected: () => false,
    accountNotApplied: () => {}
  })
  const reply = (ok: boolean) => ({
    id: 'made-up',
    ...(ok
      ? { ok, result: { capabilities: [HOST_ACCOUNT_LAUNCH_ENV_RUNTIME_CAPABILITY] } }
      : { ok, error: { code: 'made-up', message: 'made-up' } }),
    _meta: { runtimeId: 'made-up' }
  })
  let hostAnswers = false
  for (const id of ['late', 'superseded', 'stopped']) {
    registerWslOrcadHostEnvironment(id, id)
  }
  wsl.host.mockImplementation(async (method: string) =>
    reply(method === 'status.get' || hostAnswers)
  )
  const deliver = (id: string, readyAt?: number) => pushHostAccounts(() => folder, id, id, readyAt)

  deliver('late', performance.now())
  await vi.advanceTimersByTimeAsync(4_000)
  expect(track).not.toHaveBeenCalled()
  hostAnswers = true
  deliver('superseded', performance.now())
  deliver('superseded')
  await vi.advanceTimersByTimeAsync(200_000)
  expect(track.mock.calls).toEqual([
    ['wsl_account_delivery', { outcome: 'delivered', since_ready_bucket: '1s_5s' }]
  ])

  prepareClaudeLaunch.mockRejectedValue(new WslDistroStoppedError('stopped'))
  deliver('stopped', performance.now())
  await vi.advanceTimersByTimeAsync(200_000)
  expect(track.mock.calls.slice(1)).toEqual([
    ['wsl_account_delivery', { outcome: 'distro_stopped', since_ready_bucket: 'lt_1s' }]
  ])
})
