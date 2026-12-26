import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKEND_DESKTOP_CORE_CHANNEL } from '../../../shared/backend/backend-control-lane'
import {
  MainOwnedUiUpdatesSchema,
  type MainOwnedUiUpdates
} from '../../../shared/backend/backend-desktop-core-contract'
import { getDefaultUIState } from '../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendDesktopCoreCalls } from '../../backend/backend-desktop-core-ipc-registration'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { Store } from '../../persistence/loading-store/store'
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
  it('prevents an older snapshot from overwriting a newer window size, both in-flight and after a stale ui:get', async () => {
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const sent: { seq: number; updates: MainOwnedUiUpdates }[] = []
    const firstReply = Promise.withResolvers<{ seq: number }>()
    const queue = createBackendNativeUiWrites({
      nativeSettings,
      desktopCore: {
        saveNativeUiState: async (seq, updates) => {
          sent.push({ seq, updates })
          if (seq === 1) {
            return firstReply.promise
          }
          return { seq }
        },
        readNativeUiState: async () => snapshot({ windowBounds: BOUNDS_OLD }),
        prepareRestart: async () => {}
      }
    })
    queue.onConnectionChanged(true)
    const seqBeforeRead = queue.currentSeq()

    // Resize while seq 1 stays unconfirmed; an older incoming snapshot must keep the newer size.
    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_NEW, windowMaximized: false }
    })
    queue.applyIncomingUi(snapshot({ windowBounds: BOUNDS_OLD, sidebarOpen: false }))
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(nativeSettings.getUI().sidebarOpen).toBe(false)

    // Second resize arrives while seq 1 is in flight; seq 1 confirmation must not clear seq 2.
    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_FINAL }
    })
    expect(sent).toHaveLength(1)
    firstReply.resolve({ seq: 1 })
    await queue.flushOrThrow()
    expect(sent).toEqual([
      { seq: 1, updates: { windowBounds: BOUNDS_NEW, windowMaximized: false } },
      { seq: 2, updates: { windowBounds: BOUNDS_FINAL } }
    ])

    // Even after confirmation, a stale ui:get started before the resize must not revert windowBounds.
    queue.applyIncomingUi(snapshot({ windowBounds: BOUNDS_OLD }), seqBeforeRead)
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_FINAL)
    queue.dispose()
  })

  it('sends only main-owned keys and resends unconfirmed writes after a backend crash and restart', async () => {
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const attempts: { seq: number; updates: MainOwnedUiUpdates }[] = []
    const crashPending = Promise.withResolvers<{ seq: number }>()
    let failFirst = true
    const queue = createBackendNativeUiWrites({
      nativeSettings,
      desktopCore: {
        saveNativeUiState: async (seq, updates) => {
          attempts.push({ seq, updates })
          if (failFirst) {
            failFirst = false
            return crashPending.promise
          }
          return { seq }
        },
        readNativeUiState: async () => snapshot({ windowBounds: BOUNDS_OLD }),
        prepareRestart: async () => {}
      }
    })
    queue.onConnectionChanged(true)
    // Wait for initial hydration to complete first.
    await vi.waitFor(() => expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_OLD))

    // Non-main key must be filtered out; schema also rejects non-main keys on the wire.
    expect(MainOwnedUiUpdatesSchema.safeParse({ sidebarOpen: false }).success).toBe(false)
    void nativeSettings.requestCoreWrite({
      kind: 'ui',
      updates: { windowBounds: BOUNDS_NEW, sidebarOpen: false, lastUpdateCheckAt: 42 }
    })
    expect(attempts).toEqual([
      { seq: 1, updates: { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 42 } }
    ])

    // Backend crashes between the resize and its confirmation.
    queue.onConnectionChanged(false)
    crashPending.reject(new Error('Backend process exited'))
    await Promise.resolve()

    // Reconnect: stale snapshot from disk before the crash must not erase the unconfirmed resize.
    queue.applyIncomingUi(snapshot({ windowBounds: BOUNDS_OLD, lastUpdateCheckAt: 1 }))
    expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(nativeSettings.getUI().lastUpdateCheckAt).toBe(42)

    queue.onConnectionChanged(true)
    await queue.flushOrThrow()
    expect(attempts).toEqual([
      { seq: 1, updates: { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 42 } },
      { seq: 1, updates: { windowBounds: BOUNDS_NEW, lastUpdateCheckAt: 42 } }
    ])
    queue.dispose()
  })

  it('orders restart preservation (UI writes -> agent auth -> full checkpoint) and aborts updates on failure while normal restart continues', async () => {
    const dataDir = await fs.mkdtemp(join(tmpdir(), 'orca-native-ui-writes-'))
    tempDirs.push(dataDir)
    const dbPath = join(dataDir, 'profile-state.db')
    const dataFile = join(dataDir, 'orca-data.json')
    const authority = new ProfileStateSqliteAuthority(dbPath, 'native-ui-writes-test')
    const store = new Store({ dataFile, profileStateAuthority: authority })
    store.updateUI({ windowBounds: BOUNDS_OLD })
    await store.flushPendingOrThrowAsync()

    const order: string[] = []
    let failCheckpoint = false
    const origUpdateUI = store.updateUI.bind(store)
    vi.spyOn(store, 'updateUI').mockImplementation((updates) => {
      order.push('ui-write')
      return origUpdateUI(updates)
    })
    const origFlush = store.flushPendingOrThrowAsync.bind(store)
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (opts) => {
      order.push(opts?.fullCheckpoint ? 'full-checkpoint' : 'auth-flush')
      if (failCheckpoint && opts?.fullCheckpoint) {
        throw new Error('sqlite_checkpoint_failed')
      }
      return origFlush(opts)
    })
    const coreIpc = createBackendCoreIpcHost()
    const disposeCalls = registerBackendDesktopCoreCalls({
      registrar: coreIpc.registrar,
      store,
      runtime: { ensureStructuredAgentSessionHost: async () => undefined },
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
    await vi.waitFor(() => expect(nativeSettings.getUI().windowBounds).toEqual(BOUNDS_OLD))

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
    expect(store.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(store.getUI().dismissedUpdateVersion).toBe('2.0.0')

    // A failed checkpoint throws to stop an update install, while normal restart cleanup swallows it.
    failCheckpoint = true
    await expect(queue.prepareRestart()).rejects.toThrow('sqlite_checkpoint_failed')
    await expect(runBeforeRelaunchCleanup(() => queue.prepareRestart())).resolves.toBeUndefined()

    queue.dispose()
    disposeCalls()
    await store.freezeWritesAsync()
    authority.close()

    // Reopening the profile confirms saved window & updater state persisted cleanly to disk.
    const reopenedAuthority = new ProfileStateSqliteAuthority(dbPath, 'native-ui-writes-test')
    const reopened = new Store({ dataFile, profileStateAuthority: reopenedAuthority })
    try {
      expect(reopened.getUI().windowBounds).toEqual(BOUNDS_NEW)
      expect(reopened.getUI().dismissedUpdateVersion).toBe('2.0.0')
    } finally {
      await reopened.freezeWritesAsync()
      reopenedAuthority.close()
    }
  })

  it('bounds waitForInitialUI on missed snapshot, resolves early on snapshot, and cancels on abort', async () => {
    const delayed = createDetachedNativeSettingsProjection('/tmp/home')
    const startedAt = Date.now()
    await delayed.waitForInitialUI!(30)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(20)

    const aborted = createDetachedNativeSettingsProjection('/tmp/home')
    const controller = new AbortController()
    const abortWait = aborted.waitForInitialUI!(5_000, controller.signal)
    controller.abort()
    await expect(abortWait).resolves.toBeUndefined()

    const hydrated = createDetachedNativeSettingsProjection('/tmp/home')
    const wait = hydrated.waitForInitialUI!(5_000)
    hydrated.applyUi(snapshot({ windowBounds: BOUNDS_NEW, windowMaximized: true }))
    await expect(wait).resolves.toBeUndefined()
    expect(hydrated.getUI().windowBounds).toEqual(BOUNDS_NEW)
    expect(hydrated.getUI().windowMaximized).toBe(true)
  })
})
