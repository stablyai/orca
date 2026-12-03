import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import type { StatusBarItem } from '../../../../shared/ui-chrome/ui-chrome-types'
import {
  initializeRemoteAntigravityUsageSync,
  syncRemoteAntigravityUsageForConnections,
  syncRemoteAntigravityUsageOnReady
} from '../../../ipc/runtime-environments/connections/remote-antigravity-usage-sync'
import { Store } from '../../../persistence/loading-store/store'
import { ProfileStateSqliteAuthority } from '../../../persistence/profile-state/profile-state-sqlite-authority'
import { resolveProviderUsagePolicy } from '../../../providers/accounts/provider-usage-policy'
import { fetchAntigravityRateLimits } from '../../../rate-limits/providers/antigravity/antigravity-usage-fetcher'
import { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { OrcaRuntimeService } from '../../orca-runtime'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

vi.mock('../../../rate-limits/providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn(async (): Promise<ProviderRateLimits> => ({
    provider: 'antigravity',
    status: 'ok',
    session: { usedPercent: 15, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null
  }))
}))

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', async (load) => ({
  ...(await load<object>()),
  resolveEnvironment: async () => ({ id: 'remote-headless' }),
  listEnvironments: async () => []
}))

const profileId = 'remote-antigravity-usage-sync-test'
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  const errors: unknown[] = []
  for (const cleanup of cleanups.splice(0).toReversed()) {
    try {
      await cleanup()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Failed to clean up Antigravity usage sync test')
  }
})

it('syncs paired desktop Antigravity toggles into host usage and SQLite', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-antigravity-sync-'))
  cleanups.push(() => rmSync(userDataPath, { recursive: true, force: true }))
  const appEnvironment = getAppEnvironment()
  setAppEnvironment({
    ...appEnvironment,
    getPath: (name) => (name === 'userData' ? userDataPath : appEnvironment.getPath(name))
  })
  cleanups.push(() => setAppEnvironment(appEnvironment))

  const databasePath = join(userDataPath, 'profile-state.db')
  const authority = new ProfileStateSqliteAuthority(databasePath, profileId)
  const hostStore = new Store({
    dataFile: join(userDataPath, 'orca-data.json'),
    profileStateAuthority: authority
  })
  cleanups.push(() => hostStore.freezeWritesAsync())
  hostStore.updateSettings({
    disabledTuiAgents: ['claude', 'claude-agent-teams', 'codex', 'grok', 'opencode', 'opencode2']
  })
  hostStore.updateUI({ statusBarItems: ['ports', 'codex'] })
  await hostStore.flushPendingOrThrowAsync()

  const runtime = new OrcaRuntimeService(hostStore, undefined, {
    getDesktopWindowStatus: () => 'blocked'
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...CLIENT_UI_METHODS]
  })
  cleanups.push(() => server.stop())
  await server.start()

  const rateLimits = new RateLimitService()
  cleanups.push(() => rateLimits.stop())
  rateLimits.setKimiHomeResolver(async () => ({
    runtime: 'host',
    wslDistro: null,
    path: userDataPath
  }))
  rateLimits.setProviderUsagePolicyResolver((provider, context) =>
    provider === 'antigravity'
      ? resolveProviderUsagePolicy(provider, hostStore.getSettings(), hostStore.getUI(), context)
      : resolveProviderUsagePolicy(
          provider,
          hostStore.getSettings(),
          { statusBarVisible: false, statusBarItems: [] },
          { hasPairedViewer: false }
        )
  )
  const stopUiWatch = hostStore.onUIChanged(() => {
    rateLimits.reconcileProviderUsage()
  })
  cleanups.push(stopUiWatch)
  const releaseViewer = rateLimits.addUsageViewer()
  cleanups.push(releaseViewer)

  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Desk' })
  if (!offer.available) {
    throw new Error(offer.guidance)
  }
  initializeRemoteAntigravityUsageSync()
  const desktop = new RemoteRuntimeSharedControlConnection(
    pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!),
    { onReady: () => syncRemoteAntigravityUsageOnReady('remote-headless', desktop) }
  )
  cleanups.push(() => desktop.close())
  expect((await desktop.request('status.get', { probe: true }, 5_000)).ok).toBe(true)
  expect(hostStore.getUI().statusBarItems).toEqual(['ports', 'codex'])
  expect((await rateLimits.getState()).antigravity?.status).toBe('unavailable')
  expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

  async function expectPersistedItems(expected: StatusBarItem[]): Promise<void> {
    await hostStore.flushPendingOrThrowAsync()
    const reader = new ProfileStateSqliteAuthority(databasePath, profileId)
    try {
      const serialized = reader.readSerializedState()
      expect(serialized).toBeDefined()
      expect(JSON.parse(serialized!)).toMatchObject({ ui: { statusBarItems: expected } })
    } finally {
      reader.close()
    }
  }

  syncRemoteAntigravityUsageForConnections(true, [{ connection: desktop }])
  await vi.waitFor(
    async () => {
      expect(hostStore.getUI().statusBarItems).toEqual(['ports', 'codex', 'antigravity'])
      expect((await rateLimits.getState()).antigravity?.session?.usedPercent).toBe(15)
    },
    { timeout: 5_000 }
  )
  expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
  await expectPersistedItems(['ports', 'codex', 'antigravity'])

  syncRemoteAntigravityUsageForConnections(false, [{ connection: desktop }])
  await vi.waitFor(
    async () => {
      expect(hostStore.getUI().statusBarItems).toEqual(['ports', 'codex'])
      expect((await rateLimits.getState()).antigravity?.status).toBe('unavailable')
    },
    { timeout: 5_000 }
  )
  await expectPersistedItems(['ports', 'codex'])
})
