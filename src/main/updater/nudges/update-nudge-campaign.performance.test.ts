import { expect, it, vi } from 'vitest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { getPersistedUI } from '../../persistence/applying-settings/ui-state-read'
import type { Store } from '../../persistence/loading-store/store'
import { setupHeadlessServeAutoUpdater } from '../lifecycle/main-window-updater'
import type { UpdaterSetupOptions } from '../lifecycle/updater-setup'
import { UpdateNudgeCampaign } from './update-nudge-campaign'

const setup = vi.hoisted(() => ({ run: vi.fn() }))

vi.mock('electron', () => ({ app: {} }))
vi.mock('../updater-service-slot', () => ({
  loadUpdaterService: async () => ({ setupAutoUpdater: setup.run })
}))
vi.mock('../lifecycle/electron-updater-proxy-session', () => ({
  applyProxyToElectronUpdaterSession: async () => {}
}))
vi.mock('../releases/updater-emergency-policy', () => ({
  getEmergencyUpdateFloor: () => null,
  watchEmergencyUpdateFloor: () => () => {}
}))

async function connectCampaign(worktrees: number, pendingId: string) {
  let mapReads = 0
  const countedMap = <T>(value: T): Record<string, T> =>
    new Proxy(
      Object.fromEntries(Array.from({ length: worktrees }, (_, i) => [`worktree-${i}`, value])),
      {
        get: (target, key, receiver) => {
          mapReads += 1
          return Reflect.get(target, key, receiver)
        }
      }
    )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getPersistedUI reads only `ui`.
  const state = {
    ui: {
      pendingUpdateNudgeId: pendingId,
      explorerDisplayRootByWorktree: countedMap('/'),
      gitGraphFiltersByWorktree: countedMap('head'),
      showDotfilesByWorktree: countedMap(true),
      notificationsMutedByWorktree: countedMap(true)
    }
  } as unknown as PersistedState
  const writes: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater's nudge options use only these methods.
  const store = {
    getSettings: () => ({}),
    getUI: () => getPersistedUI(state, 'terminal'),
    getRawUI: () => state.ui,
    updateUI: (updates: unknown) => writes.push(updates)
  } as unknown as Store

  const options = await new Promise<UpdaterSetupOptions>((resolve) => {
    setup.run.mockImplementation((_window: unknown, value: UpdaterSetupOptions) => resolve(value))
    setupHeadlessServeAutoUpdater(
      createStoreNativeSettingsProjection(store),
      { parts: { host: { getAgentStatusSnapshotFn: null } } },
      {}
    )
  })
  const campaign = new UpdateNudgeCampaign()
  campaign.connectStore(options)
  campaign.setActive('nudge-a')
  // Proves the counted maps are the ones a full UI read walks.
  store.getUI()
  const fullReadEntries = mapReads
  mapReads = 0
  return { campaign, writes, fullReadEntries, mapReads: () => mapReads }
}

// Guards #103836: closing an offer read the whole UI state, walking four maps per worktree.
it.each([
  [750, 3_000],
  [7_500, 30_000]
])('closing an offer reads no worktree preferences at %i worktrees', async (size, fullRead) => {
  const matching = await connectCampaign(size, 'nudge-a')
  expect(matching.fullReadEntries).toBe(fullRead)
  matching.campaign.dismiss('nudge-a')
  expect(matching.mapReads()).toBe(0)
  expect(matching.writes).toEqual([
    { dismissedUpdateNudgeId: 'nudge-a' },
    { pendingUpdateNudgeId: null }
  ])

  const replaced = await connectCampaign(size, 'nudge-b')
  replaced.campaign.dismiss('nudge-a')
  expect(replaced.mapReads()).toBe(0)
  expect(replaced.writes).toEqual([])
})
