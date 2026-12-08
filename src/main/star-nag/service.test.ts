import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'

const sent: { channel: string; payload: unknown }[] = []
const track = vi.fn()

class TestContents extends EventEmitter {
  isDestroyed = () => false
  isCrashed = () => false
  isLoadingMainFrame = () => false
  send = (channel: string, payload: unknown): void => {
    sent.push({ channel, payload })
  }
}

let owner: TestContents

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: owner
      }
    ]
  }
}))
vi.mock('../github/client/fetch/orca-star', () => ({ checkOrcaStarred: async () => false }))
vi.mock('../telemetry/client', () => ({ track }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('./console-events', () => ({ logStarNagConsoleEvent: vi.fn() }))

const { StarNagService } = await import('./service')
type StarNagServiceInstance = InstanceType<typeof StarNagService>

let ui: Record<string, unknown>
let handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>
const updateUI = vi.fn((patch: Record<string, unknown>) => {
  ui = { ...ui, ...patch }
})

function createService(): StarNagServiceInstance {
  const store = { getUI: () => ui, updateUI }
  const stats = { getTotalAgentsSpawned: () => 10, onAgentStarted: () => () => undefined }
  const service = new StarNagService(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake store implements only getUI and updateUI, which StarNagService reads.
    store as unknown as ConstructorParameters<typeof StarNagService>[0],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake stats implements only the two counters StarNagService reads.
    stats as unknown as ConstructorParameters<typeof StarNagService>[1]
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake ipcMain records handlers; the service only calls handle.
  service.registerIpcHandlers({
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }
  } as unknown as Parameters<StarNagServiceInstance['registerIpcHandlers']>[0])
  return service
}

const invoke = (channel: string, ...args: unknown[]): unknown =>
  handlers.get(channel)!({ sender: owner }, ...args)
const shows = (): unknown[] =>
  sent.filter(({ channel }) => channel === 'star-nag:show').map(({ payload }) => payload)
const outcomes = (): unknown[] => track.mock.calls.map(([, props]) => props.outcome)

beforeEach(() => {
  sent.length = 0
  track.mockClear()
  updateUI.mockClear()
  ui = { starNagNextThreshold: 10, starNagBaselineAgents: 0 }
  handlers = new Map()
  owner = new TestContents()
})

it('a prompt whose toast never reached the screen is released without a dismissal or cooldown', async () => {
  createService()
  await invoke('star-nag:forceShow')
  expect(shows()).toEqual([{ mode: 'gh', surface: 'card', promptId: 1 }])

  await invoke('star-nag:releaseUnshown', 1)

  expect(updateUI).not.toHaveBeenCalled()
  expect(outcomes()).toEqual(['shown'])
  // Released, so the next trigger can ask again.
  await invoke('star-nag:forceShow')
  expect(shows()).toHaveLength(2)
  expect(shows()[1]).toMatchObject({ promptId: 2 })
})

it('a late release for an older prompt does not clear the newer one', async () => {
  createService()
  await invoke('star-nag:forceShow')
  await invoke('star-nag:releaseUnshown', 1)
  await invoke('star-nag:forceShow')

  await invoke('star-nag:releaseUnshown', 1)

  // Prompt 2 is still up, so another ask is suppressed.
  await invoke('star-nag:forceShow')
  expect(shows()).toHaveLength(2)
})

it('a release after the person already answered the prompt changes nothing', async () => {
  createService()
  await invoke('star-nag:forceShow')
  await invoke('star-nag:dismiss')
  updateUI.mockClear()

  await invoke('star-nag:releaseUnshown', 1)

  expect(updateUI).not.toHaveBeenCalled()
  expect(outcomes()).toEqual(['shown', 'dismissed'])
})

it('ignores a release that does not name a prompt', async () => {
  createService()
  await invoke('star-nag:forceShow')
  await invoke('star-nag:releaseUnshown', '1')
  await invoke('star-nag:forceShow')
  expect(shows()).toHaveLength(1)
})

it.each(['did-navigate', 'render-process-gone', 'destroyed'])(
  'a prompt lost to %s leaves the value moment available until the replacement is presented',
  async (lost) => {
    createService()
    await invoke('star-nag:agentValueMoment')
    await invoke('star-nag:showAgentValueMoment')
    expect(shows()).toHaveLength(1)
    expect(ui.starNagAgentValueMomentAppVersion).toBeUndefined()
    expect(await invoke('star-nag:agentValueMoment')).toEqual({ status: 'skipped' })
    expect(updateUI).not.toHaveBeenCalled()

    owner.emit(lost)
    if (lost !== 'did-navigate') {
      owner = new TestContents()
    }
    expect(await invoke('star-nag:agentValueMoment')).toMatchObject({ status: 'ready' })
    await invoke('star-nag:showAgentValueMoment')
    expect(shows()).toHaveLength(2)
    await invoke('star-nag:presented', 1)
    expect(updateUI).not.toHaveBeenCalled()

    await invoke('star-nag:presented', 2)
    expect(ui.starNagAgentValueMomentAppVersion).toBe('1.0.0')
    expect(ui.starNagDeferredUntil).toBeUndefined()
  }
)
