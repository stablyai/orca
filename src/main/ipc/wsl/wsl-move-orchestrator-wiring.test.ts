import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as OrchestratorModule from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import type { WslMoveOrchestratorPorts } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

const state = vi.hoisted(() => {
  const triggers: [string, string][] = []
  const sent: [string, unknown][] = []
  const wired: { ports: WslMoveOrchestratorPorts | null } = { ports: null }
  const real: { load: (() => Promise<typeof OrchestratorModule>) | null } = { load: null }
  return {
    wired,
    real,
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
  wslMoveAutoStartsEnabled: () => state.gateOpen,
  wslHostsAcceptNewWork: () => state.gateOpen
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

async function load() {
  const instance = await import('../../wsl/host-lifecycle/wsl-host-service-instance')
  const wiring = await import('./wsl-move-orchestrator-wiring')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: construction reads only getSettings.
  const store = { getSettings: () => ({ experimentalWslHosts: true }) } as never
  const register = () =>
    wiring.registerWslMoveOrchestrator(store, () => {
      throw new Error('driver not used')
    })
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
    opened?.({ sender: MAIN_WINDOW }, 'Ubuntu')
    opened?.({ sender: { id: 99 } }, 'Debian')
    expect(state.triggers).toEqual([])

    installService()

    expect(state.triggers).toEqual([['Ubuntu', 'project-opened']])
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
  it.each([
    [true, 1],
    [false, 0]
  ])('auto-starts a move on a connect wake only with the policy on (%s)', async (on, starts) => {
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
  })
})
