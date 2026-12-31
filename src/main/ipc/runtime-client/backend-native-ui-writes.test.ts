import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKEND_DESKTOP_CORE_CHANNEL } from '#shared/backend/backend-control-lane'
import {
  MainOwnedUiUpdatesSchema,
  type MainOwnedUiUpdates
} from '#shared/backend/backend-desktop-core-contract'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendDesktopCoreCalls } from '../../backend/backend-desktop-core-ipc-registration'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { Store } from '../../persistence/loading-store/store'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { runBeforeRelaunchCleanup } from '../../startup/quit/app-relaunch'
import { createBackendDesktopCoreCalls } from './backend-core-calls'
import { createBackendNativeUiWrites } from './backend-native-ui-writes'

const BOUNDS_OLD = { x: 10, y: 20, width: 1000, height: 700 }
const BOUNDS_NEW = { x: 80, y: 90, width: 1280, height: 820 }
const BOUNDS_FINAL = { x: 140, y: 150, width: 1440, height: 900 }

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }
})

function snapshot(overrides: Partial<PersistedUIState> = {}): PersistedUIState {
  return { ...getDefaultUIState(), ...overrides }
}

describe('backend-native-ui-writes', () => {
  it('seeds window place before show, prevents snapshots from overwriting window place, and allows renderer dismissedUpdateVersion', async () => {
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const sent: MainOwnedUiUpdates[] = []
    const firstReply = Promise.withResolvers<void>()
    const queue = createBackendNativeUiWrites({
      nativeSettings,
      desktopCore: {
        saveNativeUiState: async (updates) => {
          sent.push(updates)
          if (sent.length === 1) {
            return firstReply.promise
          }
        },
        prepareRestart: async () => {}
      }
    })
    await queue.seedMainWindowPlace(
      Promise.resolve([
        { windowKey: 'main', kind: 'main', bounds: BOUNDS_OLD, display: null, maximized: true }
      ])
    )
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_OLD)
    expect(nativeSettings.getUI().windowMaximized).toBe(true)

    queue.onConnectionChanged(true)
    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_NEW, windowMaximized: false }
    })
    // Older incoming snapshot must not overwrite window place, while still updating non-place keys.
    queue.applyIncomingUi(
      snapshot({
        windowBounds: BOUNDS_OLD,
        windowMaximized: true,
        sidebarOpen: false,
        dismissedUpdateVersion: '1.5.0'
      })
    )
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(nativeSettings.getUI().windowMaximized).toBe(false)
    expect(nativeSettings.getUI().sidebarOpen).toBe(false)
    expect(nativeSettings.getUI().dismissedUpdateVersion).toBe('1.5.0')

    // Second resize arrives while first save is in flight; first confirmation must not clear it.
    void nativeSettings.requestCoreWrite({ kind: 'ui', updates: { windowBounds: BOUNDS_FINAL } })
    expect(sent).toHaveLength(1)
    firstReply.resolve()
    await queue.flushOrThrow()
    expect(sent).toEqual([
      { windowBounds: BOUNDS_NEW, windowMaximized: false },
      { windowBounds: BOUNDS_FINAL }
    ])
    queue.dispose()
  })

  it('sends only main-owned keys and resends unconfirmed writes after a backend crash and restart', async () => {
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const attempts: MainOwnedUiUpdates[] = []
    const crashPending = Promise.withResolvers<void>()
    let failFirst = true
    const queue = createBackendNativeUiWrites({
      nativeSettings,
      desktopCore: {
        saveNativeUiState: async (updates) => {
          attempts.push(updates)
          if (failFirst) {
            failFirst = false
            return crashPending.promise
          }
        },
        prepareRestart: async () => {}
      }
    })
    queue.onConnectionChanged(true)

    expect(MainOwnedUiUpdatesSchema.safeParse({ sidebarOpen: false }).success).toBe(false)
    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_NEW, sidebarOpen: false, lastUpdateCheckAt: 42 }
    })
    expect(attempts).toEqual([{ windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 42 }])

    queue.onConnectionChanged(false)
    crashPending.reject(new Error('Backend process exited'))
    await Promise.resolve()

    queue.applyIncomingUi(snapshot({ windowBounds: BOUNDS_OLD, lastUpdateCheckAt: 1 }))
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(nativeSettings.getUI().lastUpdateCheckAt).toBe(42)

    queue.onConnectionChanged(true)
    await queue.flushOrThrow()
    expect(attempts).toEqual([
      { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 42 },
      { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 42 }
    ])
    queue.dispose()
  })

  it('replays confirmed session values if the backend dies before its debounced disk save', async () => {
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const attempts: MainOwnedUiUpdates[] = []
    const queue = createBackendNativeUiWrites({
      nativeSettings,
      desktopCore: {
        saveNativeUiState: async (updates) => {
          attempts.push(updates)
        },
        prepareRestart: async () => {}
      }
    })
    queue.onConnectionChanged(true)

    // Confirmed in backend memory, then backend dies before SQLite's debounced flush.
    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 99 }
    })
    await queue.flushOrThrow()
    expect(attempts).toHaveLength(1)

    queue.onConnectionChanged(false)
    queue.onConnectionChanged(true)
    // Restarted backend reads stale on-disk snapshot before resend finishes.
    queue.applyIncomingUi(snapshot({ windowBounds: BOUNDS_OLD, lastUpdateCheckAt: 1 }))
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(nativeSettings.getUI().lastUpdateCheckAt).toBe(99)

    await queue.flushOrThrow()
    expect(attempts).toEqual([
      { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 99 },
      { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 99 }
    ])
    queue.dispose()
  })

  it('orders restart preservation, keeps plain restart bounded and resilient to refused saves, and throws on strict failure', async () => {
    const dataDir = await fs.mkdtemp(join(tmpdir(), 'orca-native-ui-writes-'))
    tempDirs.push(dataDir)
    const dbPath = join(dataDir, 'profile-state.db')
    const dataFile = join(dataDir, 'orca-data.json')
    const authority = new ProfileStateSqliteAuthority(dbPath, 'native-ui-writes-test')
    const store = new Store({ dataFile, profileStateAuthority: authority })
    store.updateUI({ windowBounds: BOUNDS_OLD })
    await store.flushPendingOrThrowAsync()

    const order: string[] = []
    let failSave = false
    let failCheckpoint = false
    let hangCheckpoint = false
    const origUpdateUI = store.updateUI.bind(store)
    vi.spyOn(store, 'updateUI').mockImplementation((updates) => {
      order.push('ui-write')
      if (failSave) {
        throw new Error('save_refused')
      }
      return origUpdateUI(updates)
    })
    const origFlush = store.flushPendingOrThrowAsync.bind(store)
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (opts) => {
      order.push(opts?.fullCheckpoint ? 'full-checkpoint' : 'auth-flush')
      if (hangCheckpoint && opts?.fullCheckpoint) {
        await new Promise(() => {})
      }
      if (failCheckpoint && opts?.fullCheckpoint) {
        throw new Error('sqlite_checkpoint_failed')
      }
      return origFlush(opts)
    })
    const coreIpc = createBackendCoreIpcHost()
    const disposeCalls = registerBackendDesktopCoreCalls({
      registrar: coreIpc.registrar,
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture never requests terminal restoration.
      runtime: {
        parts: { chatHost: { ensureStructuredAgentSessionHost: async () => undefined } }
      } as OrcaRuntimeService,
      services: {
        codexRuntimeHome: {
          syncForCurrentSelection: () => {
            order.push('codex-sync')
          },
          syncActiveWslSelectionsBeforeRestart: async () => {
            order.push('wsl-codex-sync')
          }
        }
      }
    })
    const desktopCore = createBackendDesktopCoreCalls({
      readRuntimeControl: async () => null,
      callRuntimeControl: async (_method, params, signal) => {
        if (
          typeof params === 'object' &&
          params !== null &&
          'channel' in params &&
          params.channel === BACKEND_DESKTOP_CORE_CHANNEL &&
          'args' in params &&
          Array.isArray(params.args)
        ) {
          return coreIpc.invoke(
            {
              channel: BACKEND_DESKTOP_CORE_CHANNEL,
              senderId: 0,
              args: params.args
            },
            signal ?? new AbortController().signal
          )
        }
        throw new Error('Unexpected control call')
      }
    })
    const nativeSettings = createDetachedNativeSettingsProjection(dataDir)
    const queue = createBackendNativeUiWrites({ nativeSettings, desktopCore })
    queue.onConnectionChanged(true)

    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_NEW, dismissedUpdateVersion: '2.0.0' }
    })
    await queue.prepareRestart()
    expect(order).toEqual([
      'ui-write',
      'codex-sync',
      'wsl-codex-sync',
      'auth-flush',
      'full-checkpoint'
    ])

    // Plain restart still runs sign-in preservation and checkpoint after a refused save, then reports the error.
    order.length = 0
    failSave = true
    void nativeSettings.requestCoreWrite({ kind: 'ui', updates: { windowBounds: BOUNDS_FINAL } })
    await expect(queue.preparePlainRestart(500)).rejects.toThrow('save_refused')
    expect(order).toContain('codex-sync')
    expect(order).toContain('full-checkpoint')

    // A retry after a refused save applies cleanly once the error clears (no skipped retry).
    failSave = false
    await queue.flushOrThrow()
    expect(store.getUI().windowBounds).toEqual(BOUNDS_FINAL)

    // A hung checkpoint is bounded by the plain restart deadline so the restart never hangs forever.
    hangCheckpoint = true
    await expect(queue.preparePlainRestart(40)).rejects.toThrow('timed out')
    hangCheckpoint = false

    // Strict prepareRestart rejects on checkpoint failure (prepared for update installs); plain cleanup swallows it.
    failCheckpoint = true
    await expect(queue.prepareRestart()).rejects.toThrow('sqlite_checkpoint_failed')
    await expect(
      runBeforeRelaunchCleanup(() => queue.preparePlainRestart(500))
    ).resolves.toBeUndefined()

    queue.dispose()
    disposeCalls()
    await store.freezeWritesAsync()
    authority.close()

    const reopenedAuthority = new ProfileStateSqliteAuthority(dbPath, 'native-ui-writes-test')
    const reopened = new Store({ dataFile, profileStateAuthority: reopenedAuthority })
    try {
      expect(reopened.getUI().windowBounds).toEqual(BOUNDS_FINAL)
      expect(reopened.getUI().dismissedUpdateVersion).toBe('2.0.0')
    } finally {
      await reopened.freezeWritesAsync()
      reopenedAuthority.close()
    }
  })
})
