import { expect, it, vi } from 'vitest'
import { fixture } from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { AgentAwakeService } from '../../power/agent-awake-service'
import { registerSettingsHandlers } from './settings'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
let releaseProxy: (() => void) | null = null
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  nativeTheme: { themeSource: 'system' },
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => handlers.set(ch, fn),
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
  const set = (p: Record<string, unknown>) =>
    Promise.resolve(handlers.get('settings:set')!({ sender: { id: 1 } }, p))
  const waitProxy = () => vi.waitFor(() => expect(releaseProxy).not.toBeNull())
  const p1 = set({ httpProxyUrl: 'http://1.1.1.1:8', computerAwakeMode: 'on', keepScreenOn: true })
  await waitProxy()
  await set({ computerAwakeMode: 'off' })
  releaseProxy!()
  await p1
  expect(service.getStatus()).toEqual({ mode: 'off', active: false })
  releaseProxy = null
  await set({ computerAwakeMode: 'on', keepScreenOn: false })
  mac.start.mockClear()
  const proxyPatch = set({ httpProxyUrl: 'http://127.0.0.1:8081', keepScreenOn: false })
  await waitProxy()
  await store.flushPendingOrThrowAsync()
  const gate = authority.pause()
  authority.failNextWrite()
  const failingDurable = set({ alwaysForceDeleteWorktrees: true, keepScreenOn: true })
  await gate.started.promise
  expect(store.getSettings().keepScreenOn).toBe(true)
  releaseProxy!()
  await proxyPatch
  gate.finish.resolve()
  await expect(failingDurable).rejects.toThrow('profile_state_write_failed')
  expect(store.getSettings().keepScreenOn).toBe(false)
  expect(mac.start).not.toHaveBeenCalledWith(expect.any(String), true)
  service.dispose()
})
