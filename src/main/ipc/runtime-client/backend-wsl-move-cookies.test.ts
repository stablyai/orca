import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BackendRuntimeCoreIpcHostParamsSchema } from '#shared/backend/backend-runtime-contract'
import {
  emptyWslMoveBrowserCookieCopyCounts,
  WSL_MOVE_BROWSER_COOKIES_STORE_ID
} from '#shared/wsl-move/wsl-move-browser-cookie-copy'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { listWslMoveCutovers } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  scheduleWslMoveRewriteRetry,
  WSL_MOVE_REWRITE_RETRY_DELAYS_MS
} from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-rewrite-retry'
import { registerWslMoveBrowserCookieStore } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-store'
import { runWslMoveDesktopRewritePass } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite'
import {
  resetWslMoveDesktopRewriteStoresForTests,
  setWslMoveDesktopRewriteRegistryCompleteForTests
} from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite-stores'
import { productionWslMoveBrowserCookieCopyDependencies } from '../../persistence/moving-wsl-projects/startup/wsl-move-main-registration'
import { handleBackendWslMoveBrowser } from './backend-wsl-move-browser'
import { backendWslMoveBrowserCookies } from '../../backend/backend-wsl-startup'

const fake = vi.hoisted(() => {
  const storage = {
    orcaProfileId: 'qa-profile',
    storageScope: 'wsl:Ubuntu',
    authorityConnectionIdentity: 'ubuntu',
    pairingAuthorityConnectionIdentity: 'ubuntu-pairing'
  }
  return {
    copy: vi.fn(),
    flush: vi.fn(),
    hub: {
      browserSessionsInitialized: () => true,
      whenBrowserRoutePartitionsReady: async () => {},
      activeBrowserRoutePartitionOrcaProfileId: () => 'qa-profile',
      browserSessionRegistry: {
        listProfiles: () => [{ id: 'browser-profile', partition: 'persist:desktop' }]
      },
      wslHostBrowserRouteStorage: (profileId: string, environment: { id: string }) =>
        profileId === storage.orcaProfileId && environment.id === storage.storageScope
          ? { kind: 'stable', storage }
          : { kind: 'unavailable', reason: 'no-stable-partition' },
      bindWslHostBrowserRoutePartition: (target: typeof storage, browserProfileId: string) =>
        `persist:${target.storageScope}:${browserProfileId}`
    }
  }
})

vi.mock('../../startup/main-process-state', () => ({
  mainProcessState: { backend: { getConnectionState: () => ({ connected: true }) } }
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false }] }
}))
vi.mock('../../browser/hub/browser-hub-loader', () => ({
  getLoadedBrowserHub: () => fake.hub,
  loadBrowserHub: async () => fake.hub
}))
vi.mock('../../browser/cookies/browser-partition-cookie-copy', () => ({
  copyBrowserPartitionCookies: fake.copy,
  flushBrowserPartitionCookies: fake.flush
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', async (original) => ({
  ...(await original<object>()),
  listEnvironments: async () =>
    ['wsl:other', 'wsl:Ubuntu'].map((id) => ({
      id,
      name: id,
      createdAt: 0,
      updatedAt: 0,
      lastUsedAt: null,
      runtimeId: null,
      preferredEndpointId: 'fake',
      endpoints: [
        {
          id: 'fake',
          kind: 'websocket',
          label: 'fake',
          endpoint: 'ws://example.invalid:9620',
          deviceToken: 'fake-token',
          publicKeyB64: 'fake-key'
        }
      ]
    }))
}))

it('copies again and finishes when the core dies after copying but before recording completion', async () => {
  vi.useFakeTimers()
  const userDataPath = mkdtempSync(join(tmpdir(), 'backend-wsl-move-cookies-'))
  const source = 'persist:desktop'
  const destination = 'persist:wsl:Ubuntu:browser-profile'
  const secret = 'made-up-cookie'
  const jars = new Map([
    [source, secret],
    ['persist:wsl:other:browser-profile', 'other-cookie']
  ])
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fake.copy
    .mockRejectedValueOnce(new Error(`CDP refused ${secret}`))
    .mockImplementation(async (from: string, to: string) => {
      const value = jars.get(from)
      const copied = value !== undefined && !jars.has(to)
      if (copied) {
        jars.set(to, value)
      }
      return { ...emptyWslMoveBrowserCookieCopyCounts(), copied: Number(copied) }
    })
  fake.flush.mockResolvedValue(undefined)
  const pass = () => runWslMoveDesktopRewritePass({ userDataPath })
  let loseCopyReply = true
  const registerBackend = () =>
    registerWslMoveBrowserCookieStore(
      backendWslMoveBrowserCookies(userDataPath, async (params) => {
        const request = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
        if (request.op !== 'wslMoveBrowser') {
          throw new Error('expected a browser host action')
        }
        const result = await handleBackendWslMoveBrowser(request.action)
        if (request.action.kind === 'copyCookies' && loseCopyReply) {
          loseCopyReply = false
          throw new Error('core disconnected after copy')
        }
        return result
      })
    )
  try {
    seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', 'destination-committed'))
    registerBackend()
    setWslMoveDesktopRewriteRegistryCompleteForTests(true)
    await pass()
    expect(warn.mock.calls.flat().join(' ')).toContain('wsl_move_browser_copyCookies_failed')
    expect(warn.mock.calls.flat().join(' ')).not.toContain(secret)
    scheduleWslMoveRewriteRetry(userDataPath)
    await vi.advanceTimersByTimeAsync(WSL_MOVE_REWRITE_RETRY_DELAYS_MS[0] - 1)
    expect(fake.copy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(jars.get(destination)).toBe(secret)
    expect(listWslMoveCutovers(userDataPath)[0]?.rewrittenStores).not.toContain(
      WSL_MOVE_BROWSER_COOKIES_STORE_ID
    )

    resetWslMoveDesktopRewriteStoresForTests()
    registerBackend()
    setWslMoveDesktopRewriteRegistryCompleteForTests(true)
    await pass()
    expect(fake.copy.mock.calls).toEqual(Array.from({ length: 3 }, () => [source, destination]))
    expect(fake.flush.mock.calls).toEqual([[destination]])
    expect(listWslMoveCutovers(userDataPath)[0]?.phase).toBe('client-rewritten')
    expect([...jars]).toEqual([
      [source, secret],
      ['persist:wsl:other:browser-profile', 'other-cookie'],
      [destination, secret]
    ])

    // Normal mode uses the same journal and browser functions directly.
    await vi.advanceTimersByTimeAsync(WSL_MOVE_REWRITE_RETRY_DELAYS_MS[1])
    resetWslMoveDesktopRewriteStoresForTests()
    const normalDataPath = join(userDataPath, 'normal')
    mkdirSync(normalDataPath)
    jars.delete(destination)
    seedWslMoveCutover(
      normalDataPath,
      wslMoveCutoverFixture('move-normal', 'destination-committed')
    )
    registerWslMoveBrowserCookieStore(
      productionWslMoveBrowserCookieCopyDependencies(normalDataPath)
    )
    setWslMoveDesktopRewriteRegistryCompleteForTests(true)
    await runWslMoveDesktopRewritePass({ userDataPath: normalDataPath })
    expect(listWslMoveCutovers(normalDataPath)[0]?.phase).toBe('client-rewritten')
    expect(jars.get(destination)).toBe(secret)
    expect(fake.copy).toHaveBeenLastCalledWith(source, destination)
  } finally {
    warn.mockRestore()
    vi.useRealTimers()
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
