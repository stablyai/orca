import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GateModule from '../../wsl/host-lifecycle/wsl-host-gate'
import { ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { WSL_HOSTS_INTERNAL_GATE_ENV } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../shared/wsl-move/wsl-move-orchestrator-types'
import type * as OrchestratorModule from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import type { WslMoveOrchestratorPorts } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

const state = vi.hoisted(() => {
  const triggers: [string, string][] = []
  const sent: [string, unknown][] = []
  const wired: { ports: WslMoveOrchestratorPorts | null } = { ports: null }
  const real: { load: (() => Promise<typeof OrchestratorModule>) | null } = { load: null }
  // Set by the test that drives the real orchestrator: the real helper, not a stand-in.
  const autoStarts: { real: ((settings: never) => boolean) | null } = { real: null }
  return {
    wired,
    real,
    autoStarts,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    constructed: 0,
    triggers,
    sent,
    gateOpen: true,
    choicesLoaded: true
  }
})

const SIDECAR_RECORDS = [{ distro: 'Ubuntu', state: 'failed' }]
const MAIN_WINDOW = { id: 7 }

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test-user-data', getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, listener),
    removeHandler: (channel: string) => state.handlers.delete(channel)
  }
}))

vi.mock('../../window/app-window-registry', () => ({
  mainWindowWebContents: () => MAIN_WINDOW
}))

vi.mock('../../window/app-window-routing', () => ({
  sendToMainWindow: (channel: string, payload: unknown) => {
    state.sent.push([channel, payload])
    return true
  }
}))

vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => state.gateOpen,
  wslHostsOptedIn: () => state.gateOpen,
  wslMoveAutoStartsEnabled: (settings: never) =>
    state.autoStarts.real ? state.autoStarts.real(settings) : state.gateOpen,
  wslHostsAcceptNewWork: () => state.gateOpen
}))

vi.mock('./wsl-move-orchestrator-slept-panes', () => ({
  answerWslMoveSleptPanes: vi.fn(),
  noteWslMoveSleptPanesAnswerer: vi.fn(),
  requestSleptPanes: async () => ({})
}))

// The move's own machinery (driver, preview, journal, new-host release, telemetry) is never run
// here; stubbed so the wiring module loads without its import graph (most of a cold run's time).
vi.mock('./wsl-move-new-host-wiring', () => ({
  movedWslDistros: () => [],
  releaseWslMovesForNewHostNow: vi.fn(),
  turnOnWslMoveRetakeAutomations: vi.fn()
}))
vi.mock('../../persistence/moving-wsl-projects/wsl-move-driver', () => ({
  moveProjectsToWslHost: vi.fn()
}))
vi.mock('../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview', () => ({
  previewWslMove: vi.fn()
}))
vi.mock('../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal', () => ({
  listWslMoveCutoverChain: () => []
}))
vi.mock('../../telemetry/wsl-move-telemetry', () => ({ runTrackedWslMove: vi.fn() }))
vi.mock('../../telemetry/wsl-move-host-health-telemetry', () => ({
  followWslMovedHostHealth: vi.fn()
}))
vi.mock('../../telemetry/wsl-move-orchestrator-telemetry', () => ({
  trackWslMoveOrchestrator: vi.fn(),
  wslMoveOrchestratorEventProps: vi.fn()
}))

// Stands in for the real class: its constructor adopts the sidecar, which these records represent.
class MockOrchestrator {
  choicesLoaded = state.choicesLoaded
  constructor(ports: WslMoveOrchestratorPorts) {
    state.constructed += 1
    state.wired.ports = ports
  }
  list() {
    return SIDECAR_RECORDS
  }
  trigger(distro: string, trigger: string) {
    state.triggers.push([distro, trigger])
    return Promise.resolve()
  }
}

// The real class stays reachable, loaded only by the test that drives it.
vi.mock('../../persistence/moving-wsl-projects/wsl-move-orchestrator', (importOriginal) => {
  state.real.load = () => importOriginal<typeof OrchestratorModule>()
  return { WslMoveOrchestrator: MockOrchestrator }
})

// Each test re-imports the wiring after resetModules, for fresh module state. Loading it once here,
// at collection, compiles its import graph before any test runs; the per-test re-imports then
// only re-evaluate it (tens of ms) instead of the first test compiling it under its timeout.
await import('./wsl-move-orchestrator-wiring')
// The real helper behind autoMoveEnabled, loaded at collection; it reads the env on each call.
const realGate = await vi.importActual<typeof GateModule>('../../wsl/host-lifecycle/wsl-host-gate')

async function load() {
  const instance = await import('../../wsl/host-lifecycle/wsl-host-service-instance')
  const wiring = await import('./wsl-move-orchestrator-wiring')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: construction reads only these two members.
  const store = {
    getSettings: () => ({ experimentalWslHosts: true }),
    onSettingsChanged: () => () => {}
  } as never
  const register = (
    driverDeps: Parameters<typeof wiring.registerWslMoveOrchestrator>[1] = () => {
      throw new Error('driver not used')
    }
  ) => wiring.registerWslMoveOrchestrator(store, driverDeps)
  const installService = () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only these two members.
    instance.setWslHostService({
      getStatuses: () => [],
      onStatusesChanged: () => () => {}
    } as never)
  const list = () => state.handlers.get('wslMoveOrchestrator:list')?.()
  return { register, installService, list }
}

describe('registerWslMoveOrchestrator', () => {
  beforeEach(() => {
    vi.resetModules()
    state.handlers.clear()
    state.constructed = 0
    state.triggers.length = 0
    state.sent.length = 0
    state.gateOpen = true
    state.choicesLoaded = true
    state.autoStarts.real = null
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // Startup registers this before the host service is installed.
  it('builds the orchestrator once when the host service is set after registration', async () => {
    const { register, installService, list } = await load()
    register()
    expect(list()).toBeNull()
    expect(state.constructed).toBe(0)

    installService()
    installService()

    expect(state.constructed).toBe(1)
    expect(list()).toEqual(SIDECAR_RECORDS)
  })

  it('builds at once when the host service is already set', async () => {
    const { register, installService, list } = await load()
    installService()
    register()
    expect(state.constructed).toBe(1)
    expect(list()).toEqual(SIDECAR_RECORDS)
  })

  it('replays a project-opened that arrived before the host service', async () => {
    const { register, installService } = await load()
    register()
    const opened = state.handlers.get('wslMoveOrchestrator:projectOpened')
    opened?.({ sender: MAIN_WINDOW }, 'Ubuntu', true)
    opened?.({ sender: MAIN_WINDOW }, 'Ubuntu', false)
    opened?.({ sender: MAIN_WINDOW }, 'Fedora', false)
    opened?.({ sender: { id: 99 } }, 'Debian', true)
    expect(state.triggers).toEqual([])

    installService()

    expect(state.triggers).toEqual([
      ['Ubuntu', 'project-opened'],
      ['Fedora', 'project-restored']
    ])
  })

  it('publishes the adopted sidecar records on construction', async () => {
    const { register, installService } = await load()
    register()
    installService()
    expect(state.sent).toEqual([['wslMoveOrchestrator:status', SIDECAR_RECORDS]])
  })

  it('lists nothing while the saved choices are unread, so the window waits for a publish', async () => {
    state.choicesLoaded = false
    const { register, installService, list } = await load()
    register()
    installService()
    expect(list()).toBeNull()
  })

  it('builds nothing while the gate is closed', async () => {
    state.gateOpen = false
    const { register, installService, list } = await load()
    register()
    installService()
    expect(state.constructed).toBe(0)
    expect(list()).toEqual([])
  })

  // The real orchestrator, driven by the policy ports the wiring built; only I/O ports are faked.
  // autoMoveEnabled goes through the real helper here, so ORCA_WSL_MOVE_AUTO=0 must stop it.
  it.each([
    [true, undefined, 1],
    [false, undefined, 0],
    [true, '0', 0]
  ])(
    'auto-starts a move on a connect wake only with the policy on (%s, auto env %s)',
    async (on, autoEnv, starts) => {
      vi.stubEnv(WSL_HOSTS_INTERNAL_GATE_ENV, '1')
      if (autoEnv !== undefined) {
        vi.stubEnv('ORCA_WSL_MOVE_AUTO', autoEnv)
      }
      state.autoStarts.real = realGate.wslMoveAutoStartsEnabled
      const policy = await import('../../wsl/host-lifecycle/wsl-move-auto-move-policy')
      policy.noteWslMoveAutoMoveAtLaunch(on)
      policy.noteWslMoveAutoMoveLive(on)
      const { register, installService } = await load()
      register()
      installService()
      await import('../../persistence/moving-wsl-projects/wsl-move-orchestrator')
      const wired = state.wired.ports
      if (!wired || !state.real.load) {
        throw new Error('the wiring built no orchestrator')
      }
      const { WslMoveOrchestrator } = await state.real.load()
      const { fakePorts } =
        await import('../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support')
      const ports = fakePorts({
        autoMoveEnabled: wired.autoMoveEnabled,
        autoMovesBridgeProjects: wired.autoMovesBridgeProjects
      })
      const orchestrator = new WslMoveOrchestrator(ports)
      await orchestrator.trigger('Ubuntu', 'connect')
      await orchestrator.whenIdle()
      orchestrator.dispose()
      expect(ports.start).toHaveBeenCalledTimes(starts)
    }
  )

  it.each([
    ['starts the move once the host connected', null],
    ['keeps the move waiting, with the reason, when the host will not connect', 'no server']
  ])("the user's Check again connects a host that is off, and %s", async (_label, failure) => {
    const { register, installService } = await load()
    const connect = vi.fn(async () => {
      if (failure) {
        throw new Error(failure)
      }
    })
    const hosts = {
      recordForEnvironment: async () => ({}),
      getStatuses: () => [],
      connect,
      ensureForRuntimeCall: async () => {
        throw new Error("The WSL host Ubuntu isn't connected.")
      }
    }
    const { connectWslMoveHostService } = await import('./wsl-move-host-connect')
    const plan =
      await import('../../persistence/moving-wsl-projects/execution/wsl-move-driver-plan')
    const { previewWslMove } =
      await import('../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview')
    const { fakePorts, ready } =
      await import('../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support')
    vi.mocked(previewWslMove).mockImplementation(async (deps, request) => {
      const host = await plan.connectWslMoveHost(deps, request, false)
      return 'outcome' in host ? host : ready('Ubuntu')
    })
    register(
      (mode) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connect reads only this member.
        ({
          connectHost: async () => {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connect reads only these members.
            await connectWslMoveHostService(hosts as never, '/profile', 'Ubuntu', mode)
            return { capabilities: [ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY] }
          }
        }) as never
    )
    installService()
    await import('../../persistence/moving-wsl-projects/wsl-move-orchestrator')
    const wired = state.wired.ports
    if (!wired || !state.real.load) {
      throw new Error('the wiring built no orchestrator')
    }
    const { WslMoveOrchestrator } = await state.real.load()
    const ports = fakePorts({ preview: wired.preview, isHostReady: () => false })
    const orchestrator = new WslMoveOrchestrator(ports)
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    orchestrator.dispose()
    expect(connect).toHaveBeenCalledOnce()
    expect(ports.start).toHaveBeenCalledTimes(failure ? 0 : 1)
    if (failure) {
      expect(orchestrator.list()).toMatchObject([
        { userAsked: true, state: { kind: 'backoff', error: 'no server' } }
      ])
    }
  })

  it("never connects a host for a waiting move of the user's without their click", async () => {
    const { register, installService } = await load()
    const modes: string[] = []
    const { previewWslMove } =
      await import('../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview')
    const { fakePorts, ready } =
      await import('../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support')
    vi.mocked(previewWslMove).mockReset()
    vi.mocked(previewWslMove).mockResolvedValue(ready('Ubuntu'))
    register((mode) => {
      modes.push(mode)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked preview takes them.
      return {} as never
    })
    installService()
    await import('../../persistence/moving-wsl-projects/wsl-move-orchestrator')
    const wired = state.wired.ports
    if (!wired || !state.real.load) {
      throw new Error('the wiring built no orchestrator')
    }
    const { WslMoveOrchestrator } = await state.real.load()
    const record: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'pending' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      userAsked: true,
      userAskedAt: 0
    }
    const triggers = ['timer', 'startup', 'connect', 'project-opened', 'project-restored'] as const
    for (const trigger of triggers) {
      const orchestrator = new WslMoveOrchestrator(
        fakePorts({
          preview: wired.preview,
          load: () => ({
            kind: 'readable',
            records: new Map([[wslMoveJournalKey('Ubuntu'), record]]),
            unknownKeys: new Set()
          })
        })
      )
      await orchestrator.trigger('Ubuntu', trigger)
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    expect(modes).toEqual(triggers.map(() => 'automatic'))
  })

  it('starts, settles and re-takes a move over the automatic connect', async () => {
    const { register, installService } = await load()
    const modes: string[] = []
    register((mode) => {
      modes.push(mode)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only mocks take them.
      return {} as never
    })
    installService()
    const { releaseWslMovesForNewHostNow } = await import('./wsl-move-new-host-wiring')
    vi.mocked(releaseWslMovesForNewHostNow).mockImplementation(
      async (_store, _path, _distro, deps) => {
        deps()
        return { kind: 'failed', detail: 'not run' }
      }
    )
    const wired = state.wired.ports
    await wired?.start('Ubuntu', () => true, {}, 'user')
    await wired?.settleMove('Ubuntu')
    await wired?.releaseForNewHost('Ubuntu')
    expect(modes).toEqual(['automatic', 'automatic', 'automatic'])
  })
})
