import { expect, it, vi } from 'vitest'
import type { IpcHandleListener } from '../ipc/lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { StatsCollector } from '../stats/collector'
import { StarNagService } from './service'

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0' })
}))
vi.mock('../github/client/fetch/orca-star', () => ({}))
vi.mock('../telemetry/client', () => ({ track: () => {} }))

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The surviving card only uses profile reads, writes, flush and the agent total.
  return value as T
}

it('saves Later from a surviving card once when the replacement core has no session', async () => {
  const ui = { starNagNextThreshold: 35, starNagBaselineAgents: 0 }
  let saved = { ...ui }
  const store = testDouble<Store>({
    getUI: () => ui,
    updateUI: (patch: Partial<typeof ui>) => Object.assign(ui, patch),
    flushPendingOrThrowAsync: async () => {
      saved = { ...ui }
    }
  })
  const stats = testDouble<StatsCollector>({ getTotalAgentsSpawned: () => 39 })
  const service = new StarNagService(
    store,
    stats,
    {
      primaryId: () => 1,
      show: () => true,
      hide: () => {},
      recorderId: () => undefined,
      watchRecorder: () => () => {}
    },
    true
  )
  const handlers = new Map<string, IpcHandleListener>()
  service.registerIpcHandlers({ handle: (channel, listener) => handlers.set(channel, listener) })
  const later = handlers.get('star-nag:later')!
  const event = testDouble<Parameters<IpcHandleListener>[0]>({ sender: { id: 1 } })
  await Promise.all([later(event), later(event)])
  await later(event)
  expect(saved).toMatchObject({ starNagNextThreshold: 70, starNagBaselineAgents: 39 })
})
