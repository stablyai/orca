import { afterEach, describe, expect, it, vi } from 'vitest'
import { setInstalledBunAotRuntimePath } from '../../../shared/runtime/desktop-bun-aot-runtime'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'
import { AI_VAULT_SERVICE_PROTOCOL_VERSION } from './session-scanner-service-protocol'
import { canWakeAiVaultServiceInBackground } from './session-scanner-service-spawn'

const TEN_MINUTES_MS = 10 * 60_000
const platform = process.platform
const versions = process.versions

function runAs(host: { platform: NodeJS.Platform; electron: boolean; bunRuntime: string | null }) {
  Object.defineProperty(process, 'platform', { value: host.platform, configurable: true })
  Object.defineProperty(process, 'versions', {
    value: { ...versions, electron: host.electron ? '42.0.0' : undefined },
    configurable: true
  })
  setInstalledBunAotRuntimePath(host.bunRuntime)
}

const sessionSearch = {
  databasePath: '/tmp/search.sqlite',
  roots: {},
  settings: { enabled: true, historyDays: null }
}

const settledStatus = {
  enabled: true,
  phase: 'current',
  filesIndexed: 12,
  filesDue: 0,
  filesFailed: 0,
  messagesIndexed: 48,
  degradedRoots: [],
  lastReconcileAt: 1_740_000_000_000,
  lastSweepCompletedAt: 1_740_000_000_000,
  sessionsByAgent: { claude: 12 },
  generation: 24
}

/** A client whose first scanner indexed everything and then retired for being idle. */
function retiredClient(): { client: AiVaultScannerServiceClient; children: FakeChild[] } {
  const children: FakeChild[] = []
  const client = new AiVaultScannerServiceClient({
    processFactory: () => {
      const child = new FakeChild()
      children.push(child)
      return fakeProcess(child)
    },
    canWakeInBackground: canWakeAiVaultServiceInBackground,
    init: () => ({ sessionParseCache: null, sessionSearch }),
    idleTimeoutMs: 1_000
  })
  client.updateSessionSearch(sessionSearch)
  const [first] = children
  first.emit('message', { type: 'ready', protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION, pid: 101 })
  // `updateSessionSearch` and the launch each take an epoch.
  first.emit('message', { type: 'searchState', idle: true, status: settledStatus, epoch: 2 })
  vi.advanceTimersByTime(1_000)
  expect(first.sent).toContainEqual({ type: 'shutdown' })
  return { client, children }
}

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  Object.defineProperty(process, 'versions', { value: versions, configurable: true })
  setInstalledBunAotRuntimePath(null)
})

describe('AiVaultScannerServiceClient background wake', () => {
  it.each(['searchStatus', 'searchSessions'] as const)(
    'never launches the Windows Electron executable on its own, but %s still starts a reindex',
    async (operation) => {
      vi.useFakeTimers()
      runAs({ platform: 'win32', electron: true, bunRuntime: null })
      const { client, children } = retiredClient()
      try {
        await expect(
          client.request({ type: 'request', operation: 'searchStatus' })
        ).resolves.toEqual(settledStatus)
        vi.advanceTimersByTime(6 * TEN_MINUTES_MS)
        expect(children).toHaveLength(1)

        const pending = client.request(
          operation === 'searchStatus'
            ? { type: 'request', operation }
            : { type: 'request', operation, request: { query: 'needle' } }
        )
        pending.catch(() => undefined)
        expect(children).toHaveLength(2)
        expect(children[1].sent[0]).toMatchObject({
          type: 'init',
          sessionSearch: { settings: { enabled: true } }
        })
      } finally {
        client.dispose()
      }
    }
  )

  it.each([
    { platform: 'win32', electron: true, bunRuntime: process.execPath },
    { platform: 'win32', electron: false, bunRuntime: null },
    { platform: 'darwin', electron: true, bunRuntime: null },
    { platform: 'linux', electron: true, bunRuntime: null }
  ] as const)('still wakes every 10 minutes on %o', (host) => {
    vi.useFakeTimers()
    runAs(host)
    const { client, children } = retiredClient()
    try {
      vi.advanceTimersByTime(TEN_MINUTES_MS)
      expect(children).toHaveLength(2)
    } finally {
      client.dispose()
    }
  })

  it('resumes waking once the Bun runtime replaces the Windows Electron fallback', () => {
    vi.useFakeTimers()
    runAs({ platform: 'win32', electron: true, bunRuntime: null })
    const { client, children } = retiredClient()
    try {
      vi.advanceTimersByTime(TEN_MINUTES_MS)
      expect(children).toHaveLength(1)
      setInstalledBunAotRuntimePath(process.execPath)
      vi.advanceTimersByTime(TEN_MINUTES_MS)
      expect(children).toHaveLength(2)
    } finally {
      client.dispose()
    }
  })
})
