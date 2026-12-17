import { expect, it, vi } from 'vitest'
import { fixture } from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { AgentAwakeService } from '../../power/agent-awake-service'
import { registerSettingsHandlers } from './settings'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
let releaseProxy: (() => void) | null = null
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  nativeTheme: { themeSource: 'system' },
  ipcMain: {
    handle: (c: string, fn: (...a: unknown[]) => Promise<unknown>) => handlers.set(c, fn),
    on: vi.fn(),
    removeHandler: vi.fn()
  }
}))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))
vi.mock('../../network/proxy-settings', () => ({
  applyElectronProxySettings: () => new Promise<void>((r) => void (releaseProxy = r))
}))
it('keeps awake mode and screen hold synced across proxy waits and rolled-back durable saves', async () => {
  const { store, authority } = await fixture()
  const mac = { start: vi.fn(() => true), stop: vi.fn(), dispose: vi.fn() }
  const service = new AgentAwakeService({
    blocker: { start: () => 1, stop: vi.fn(), isStarted: () => false },
    macosAssertion: mac,
    platform: 'darwin',
    powerMonitor: null
  })
  registerSettingsHandlers(store, service)
  const set = (p: object) => handlers.get('settings:set')!({ sender: { id: 1 } }, p)
  const failDurable = async (p: Record<string, unknown>, during: () => Promise<unknown>) => {
    await store.flushPendingOrThrowAsync()
    const [g] = [authority.pause(), authority.failNextWrite()]
    const req = set({ alwaysForceDeleteWorktrees: true, ...p })
    await g.started.promise
    await during()
    g.finish.resolve()
    await expect(req).rejects.toThrow('profile_state_write_failed')
  }
  const p1 = set({ httpProxyUrl: 'http://1.1.1.1:8', computerAwakeMode: 'on', keepScreenOn: true })
  await vi.waitFor(() => expect(releaseProxy).not.toBeNull())
  await set({ computerAwakeMode: 'off' })
  releaseProxy!()
  await p1
  expect(service.getStatus()).toEqual({ mode: 'off', active: false })
  releaseProxy = null
  await set({ computerAwakeMode: 'on', keepScreenOn: false })
  mac.start.mockClear()
  const p2 = set({ httpProxyUrl: 'http://1.1.1.1:9', keepScreenOn: false })
  await vi.waitFor(() => expect(releaseProxy).not.toBeNull())
  await failDurable({ keepScreenOn: true }, () => (releaseProxy!(), p2))
  expect(store.getSettings().keepScreenOn).toBe(false)
  expect(mac.start).not.toHaveBeenCalledWith(expect.any(String), true)
  await set({ computerAwakeMode: 'off', keepScreenOn: false })
  await failDurable({ computerAwakeMode: 'auto' }, () => set({ computerAwakeMode: 'on' }))
  const s = store.getSettings()
  expect([s.computerAwakeMode, s.keepComputerAwakeWhileAgentsRun]).toEqual(['on', true])
  service.dispose()
})
