import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Display } from 'electron'

type FakeDisplay = Pick<Display, 'id' | 'bounds' | 'workArea' | 'scaleFactor'>

const screenState = vi.hoisted((): { displays: FakeDisplay[] } => ({
  displays: []
}))

vi.mock('electron', () => ({
  app: { on: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  screen: {
    getAllDisplays: () => screenState.displays,
    getDisplayMatching: (rect: { x: number; y: number; width: number; height: number }) => {
      let best = screenState.displays[0]
      let bestArea = -1
      for (const display of screenState.displays) {
        const b = display.bounds
        const ox = Math.max(0, Math.min(rect.x + rect.width, b.x + b.width) - Math.max(rect.x, b.x))
        const oy = Math.max(
          0,
          Math.min(rect.y + rect.height, b.y + b.height) - Math.max(rect.y, b.y)
        )
        const area = ox * oy
        if (area > bestArea) {
          bestArea = area
          best = display
        }
      }
      if (!best) {
        throw new Error('No displays available')
      }
      return best
    }
  }
}))

import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind,
  type AppWindowRestore
} from '../app-window-registry'
import { AppWindowListCoordinator } from './app-window-list-coordinator'
import {
  WindowListPersistence,
  parsePersistedWindowList,
  windowListFilePath
} from './window-list-persistence'
import { planWindowRestore } from './window-list-restore-plan'
import { PERSISTED_WINDOW_LIST_VERSION, type PersistedWindowRecord } from './window-list-types'
import { isPlainRecord } from '#shared/validation/plain-record'

const DISPLAY_PRIMARY: FakeDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 25, width: 1920, height: 1055 },
  scaleFactor: 2
}

const DISPLAY_SECONDARY: FakeDisplay = {
  id: 2,
  bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
  workArea: { x: 1920, y: 25, width: 2560, height: 1415 },
  scaleFactor: 1
}

let nextWebContentsId = 100

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  isDestroyed = (): boolean => this.destroyed
}

class FakeBrowserWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  maximized = false
  fullScreen = false
  minimized = false
  visible = false
  bounds: { x: number; y: number; width: number; height: number }

  constructor(bounds: { x: number; y: number; width: number; height: number }) {
    super()
    this.bounds = { ...bounds }
  }

  isDestroyed = (): boolean => this.destroyed
  isMaximized = (): boolean => this.maximized
  isFullScreen = (): boolean => this.fullScreen
  isMinimized = (): boolean => this.minimized
  isVisible = (): boolean => this.visible
  getBounds = (): { x: number; y: number; width: number; height: number } => ({ ...this.bounds })
  getNormalBounds = (): { x: number; y: number; width: number; height: number } => ({
    ...this.bounds
  })

  paint(): void {
    this.visible = true
    this.emit('ready-to-show')
  }

  close(): void {
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function asBrowserWindow(window: FakeBrowserWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeBrowserWindow implements the BrowserWindow surface read by registry and window list
  return window as unknown as BrowserWindow
}

function readRecordField(payload: unknown, key: string): unknown {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  return Object.hasOwn(payload, key) ? payload[key] : undefined
}

function registerFakeWindow(options: {
  kind: AppWindowKind
  restore: AppWindowRestore
  windowKey?: string
  bounds?: { x: number; y: number; width: number; height: number }
  maximized?: boolean
  fullScreen?: boolean
}): FakeBrowserWindow {
  const window = new FakeBrowserWindow(
    options.bounds ?? { x: 100, y: 80, width: 1100, height: 760 }
  )
  window.maximized = options.maximized === true
  window.fullScreen = options.fullScreen === true
  registerAppWindow(asBrowserWindow(window), {
    kind: options.kind,
    restore: options.restore,
    ...(options.windowKey !== undefined ? { windowKey: options.windowKey } : {})
  })
  return window
}

describe('window list persistence and sequenced restore', () => {
  let profileDir: string
  let coordinator: AppWindowListCoordinator | null = null

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    screenState.displays = [DISPLAY_PRIMARY, DISPLAY_SECONDARY]
    profileDir = mkdtempSync(join(tmpdir(), 'orca-window-list-'))
  })

  afterEach(() => {
    coordinator?.dispose()
    coordinator = null
    resetAppWindowRegistryForTests()
    rmSync(profileDir, { recursive: true, force: true })
  })

  it('round-trips open full windows with stable keys, bounds, display and opaque payload, excluding companions', async () => {
    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      yieldAfterPaint: () => Promise.resolve(),
      platform: 'darwin'
    })
    await coordinator.initialize(profileDir)

    const mainWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 40, y: 60, width: 1400, height: 900 }
    })
    const projectWin = registerFakeWindow({
      kind: 'project',
      restore: 'window-list',
      windowKey: 'proj-alpha',
      bounds: { x: 2000, y: 100, width: 1200, height: 850 }
    })
    const workspaceWin = registerFakeWindow({
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'ws-nested',
      bounds: { x: 2100, y: 140, width: 1000, height: 700 },
      maximized: true
    })
    // Companion windows keep their own bounds/lifecycle and must never enter the full window list.
    const dashboardWin = registerFakeWindow({
      kind: 'dashboard',
      restore: 'own',
      bounds: { x: 200, y: 200, width: 960, height: 720 }
    })
    const spaceWin = registerFakeWindow({
      kind: 'space',
      restore: 'none',
      bounds: { x: 300, y: 220, width: 1180, height: 820 }
    })

    coordinator.setWindowPayload('proj-alpha', {
      claims: [{ kind: 'project', id: 'local:repo-alpha' }]
    })
    coordinator.setWindowPayload(
      'ws-nested',
      { claims: [{ kind: 'workspace', id: 'local:wt-1', instanceId: 'inst-1' }] },
      { parentWindowKey: 'proj-alpha' }
    )

    coordinator.freezeAndFlushForQuit()
    // Teardown closes after freeze must not erase the persisted list.
    workspaceWin.close()
    projectWin.close()
    mainWin.close()
    dashboardWin.close()
    spaceWin.close()

    const loaded = await new WindowListPersistence(windowListFilePath(profileDir)).read()
    expect(loaded).toEqual([
      {
        windowKey: 'main',
        kind: 'main',
        bounds: { x: 40, y: 60, width: 1400, height: 900 },
        display: { id: 1, bounds: DISPLAY_PRIMARY.bounds, scaleFactor: 2 }
      },
      {
        windowKey: 'proj-alpha',
        kind: 'project',
        bounds: { x: 2000, y: 100, width: 1200, height: 850 },
        display: { id: 2, bounds: DISPLAY_SECONDARY.bounds, scaleFactor: 1 },
        payload: { claims: [{ kind: 'project', id: 'local:repo-alpha' }] }
      },
      {
        windowKey: 'ws-nested',
        kind: 'workspace',
        bounds: { x: 2100, y: 140, width: 1000, height: 700 },
        display: { id: 2, bounds: DISPLAY_SECONDARY.bounds, scaleFactor: 1 },
        maximized: true,
        parentWindowKey: 'proj-alpha',
        payload: { claims: [{ kind: 'workspace', id: 'local:wt-1', instanceId: 'inst-1' }] }
      }
    ])
  })

  it('prunes corrupt, companion, duplicate and unrestorable entries, validates bounds, and caps macOS fullscreen per display', () => {
    // Disconnect the secondary monitor before planning restore.
    screenState.displays = [DISPLAY_PRIMARY]

    const parsed = parsePersistedWindowList({
      version: PERSISTED_WINDOW_LIST_VERSION,
      windows: [
        {
          windowKey: 'dashboard',
          kind: 'dashboard',
          bounds: { x: 50, y: 50, width: 960, height: 720 },
          display: { id: 1 }
        },
        {
          windowKey: 'bad-main',
          kind: 'main',
          bounds: { x: 50, y: 50, width: 960, height: 720 },
          display: { id: 1 }
        },
        {
          windowKey: 'main',
          kind: 'workspace',
          bounds: { x: 50, y: 50, width: 960, height: 720 },
          display: { id: 1 }
        },
        {
          windowKey: 'ws-dup',
          kind: 'workspace',
          bounds: { x: 80, y: 80, width: 900, height: 600 },
          display: { id: 1 },
          payload: { id: 'first' }
        },
        {
          windowKey: 'ws-dup',
          kind: 'workspace',
          bounds: { x: 90, y: 90, width: 900, height: 600 },
          display: { id: 1 },
          payload: { id: 'second' }
        }
      ]
    })
    expect(parsed).toEqual([
      {
        windowKey: 'ws-dup',
        kind: 'workspace',
        bounds: { x: 80, y: 80, width: 900, height: 600 },
        display: { id: 1 },
        payload: { id: 'first' }
      }
    ])

    const savedRecords: PersistedWindowRecord[] = [
      // Child listed before parents to verify parents-before-children ordering.
      {
        windowKey: 'tab-1',
        kind: 'tab',
        bounds: { x: 100, y: 100, width: 800, height: 600 },
        display: { id: 1 },
        parentWindowKey: 'ws-live',
        payload: { tabs: ['live-tab', 'dead-tab'] }
      },
      {
        windowKey: 'ws-dead',
        kind: 'workspace',
        bounds: { x: 100, y: 100, width: 900, height: 650 },
        display: { id: 1 },
        payload: { deleted: true }
      },
      {
        windowKey: 'ws-live',
        kind: 'workspace',
        bounds: { x: 120, y: 100, width: 900, height: 650 },
        display: { id: 1 },
        fullScreen: true,
        parentWindowKey: 'proj-offscreen',
        payload: { workspace: 'wt-1' }
      },
      {
        // Saved on disconnected secondary monitor -> bounds discarded, fullScreen cleared, window still restorable.
        windowKey: 'proj-offscreen',
        kind: 'project',
        bounds: { x: 2200, y: 100, width: 1200, height: 800 },
        display: { id: 2 },
        fullScreen: true,
        payload: { project: 'repo-1' }
      },
      {
        // Saved below minimum size -> bounds discarded by P1's restorableWindowBounds.
        windowKey: 'ws-tiny',
        kind: 'workspace',
        bounds: { x: 100, y: 100, width: 200, height: 150 },
        display: { id: 1 },
        payload: { workspace: 'wt-2' }
      },
      {
        windowKey: 'main',
        kind: 'main',
        bounds: { x: 40, y: 40, width: 1400, height: 900 },
        display: { id: 1 },
        fullScreen: true
      }
    ]

    const plan = planWindowRestore(savedRecords, {
      platform: 'darwin',
      supportedSecondaryKinds: new Set(['project', 'workspace', 'tab']),
      filter: (record) => {
        if (readRecordField(record.payload, 'deleted') === true) {
          return { restorable: false }
        }
        const tabs = readRecordField(record.payload, 'tabs')
        if (Array.isArray(tabs)) {
          return {
            restorable: true,
            payload: { tabs: tabs.filter((tab) => tab !== 'dead-tab') }
          }
        }
        return { restorable: true }
      }
    })

    expect(plan.prunedKeys).toEqual(['ws-dead'])
    expect(plan.primary).toEqual({
      windowKey: 'main',
      kind: 'main',
      bounds: { x: 40, y: 40, width: 1400, height: 900 },
      display: { id: 1, bounds: DISPLAY_PRIMARY.bounds, scaleFactor: 2 },
      maximized: false,
      fullScreen: true
    })
    // Parents before children: project -> workspaces -> tab.
    expect(plan.secondaries.map((entry) => entry.windowKey)).toEqual([
      'proj-offscreen',
      'ws-live',
      'ws-tiny',
      'tab-1'
    ])
    // Disconnected monitor bounds discarded and fullscreen cleared.
    expect(plan.secondaries[0]).toMatchObject({
      windowKey: 'proj-offscreen',
      bounds: null,
      display: null,
      fullScreen: false
    })
    // Same display as fullscreen primary on macOS -> fullscreen downgraded to false.
    expect(plan.secondaries[1]).toMatchObject({
      windowKey: 'ws-live',
      bounds: { x: 120, y: 100, width: 900, height: 650 },
      fullScreen: false
    })
    // Below-minimum bounds discarded.
    expect(plan.secondaries[2]).toMatchObject({
      windowKey: 'ws-tiny',
      bounds: null,
      display: null
    })
    // Surviving tab window keeps pruned payload.
    expect(plan.secondaries[3]?.payload).toEqual({ tabs: ['live-tab'] })
  })

  it('does not clobber un-restored windows when quit interrupts launch restore', async () => {
    const file = windowListFilePath(profileDir)
    const initialDocument = JSON.stringify(
      {
        version: PERSISTED_WINDOW_LIST_VERSION,
        windows: [
          {
            windowKey: 'main',
            kind: 'main',
            bounds: { x: 40, y: 40, width: 1400, height: 900 },
            display: { id: 1 }
          },
          {
            windowKey: 'proj-1',
            kind: 'project',
            bounds: { x: 100, y: 80, width: 1200, height: 800 },
            display: { id: 1 },
            payload: { project: 'repo-1' }
          }
        ]
      },
      null,
      2
    )
    writeFileSync(file, `${initialDocument}\n`, 'utf-8')

    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5_000,
      yieldAfterPaint: () => Promise.resolve()
    })
    await coordinator.initialize(profileDir)
    const openSpy = vi.fn(() => null)
    coordinator.registerSecondaryWindowOpener('project', openSpy)

    const primaryWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 40, y: 40, width: 1400, height: 900 }
    })

    const restorePromise = coordinator.restoreSecondaryWindowsAfterPrimary(
      asBrowserWindow(primaryWin)
    )

    // Quit fires before primary paints and before proj-1 is restored.
    coordinator.freezeAndFlushForQuit()
    const result = await restorePromise
    expect(result.aborted).toBe(true)
    expect(openSpy).not.toHaveBeenCalled()
    expect(readFileSync(file, 'utf-8')).toBe(`${initialDocument}\n`)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the saved windows when the list cannot be read at launch',
    async () => {
      const file = windowListFilePath(profileDir)
      const window = { bounds: null, display: null }
      const saved = JSON.stringify({
        version: PERSISTED_WINDOW_LIST_VERSION,
        windows: [
          { ...window, windowKey: 'main', kind: 'main' },
          { ...window, windowKey: 'proj-1', kind: 'project' }
        ]
      })
      writeFileSync(file, saved, 'utf-8')
      chmodSync(file, 0o000)
      coordinator = new AppWindowListCoordinator({ saveDebounceMs: 0, firstPaintFallbackMs: 0 })
      await coordinator.initialize(profileDir)
      registerFakeWindow({ kind: 'main', restore: 'window-list' })
      registerFakeWindow({ kind: 'project', restore: 'window-list', windowKey: 'proj-2' })

      coordinator.freezeAndFlushForQuit()
      chmodSync(file, 0o600)
      expect(readFileSync(file, 'utf-8')).toBe(saved)

      coordinator.resumeAfterQuitAborted()
      await vi.waitFor(async () => {
        const persisted = await new WindowListPersistence(file).read()
        expect(persisted.map(({ windowKey }) => windowKey)).toEqual(['main', 'proj-2', 'proj-1'])
      })
    }
  )

  it('preserves the window list across macOS update restarts where windows close before before-quit, and resumes after an abort', async () => {
    const file = windowListFilePath(profileDir)
    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      yieldAfterPaint: () => Promise.resolve(),
      platform: 'darwin'
    })
    await coordinator.initialize(profileDir)

    const mainWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 40, y: 60, width: 1400, height: 900 }
    })
    const projWin = registerFakeWindow({
      kind: 'project',
      restore: 'window-list',
      windowKey: 'proj-update',
      bounds: { x: 100, y: 100, width: 1200, height: 800 }
    })
    const wsWin = registerFakeWindow({
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'ws-update',
      bounds: { x: 140, y: 140, width: 960, height: 700 }
    })
    coordinator.setWindowPayload('proj-update', { project: 'repo-update' })
    coordinator.setWindowPayload('ws-update', { workspace: 'wt-update' })

    // 1) Aborted update install: freeze before quitAndInstall, then resume; later closes must still persist.
    coordinator.freezeAndFlushForQuit()
    coordinator.resumeAfterQuitAborted()
    wsWin.close()

    // 2) Successful macOS update install: freeze before quitAndInstall, every window closes, then before-quit fires with 0 live windows.
    coordinator.freezeAndFlushForQuit()
    projWin.close()
    mainWin.close()
    coordinator.freezeAndFlushForQuit()

    const persisted = await new WindowListPersistence(file).read()
    expect(persisted.map((entry) => entry.windowKey)).toEqual(['main', 'proj-update'])
    expect(persisted[1]?.payload).toEqual({ project: 'repo-update' })
  })

  it.each([
    { moveSaved: false, expected: { x: 2020, y: 80, width: 1100, height: 750 } },
    { moveSaved: true, expected: { x: 2100, y: 90, width: 1100, height: 750 } }
  ])(
    'keeps a window on the display it was maximized on (move saved: $moveSaved)',
    async ({ moveSaved, expected }) => {
      coordinator = new AppWindowListCoordinator({
        saveDebounceMs: 10,
        yieldAfterPaint: () => Promise.resolve(),
        platform: 'darwin'
      })
      await coordinator.initialize(profileDir)
      const createdBounds = { x: 100, y: 80, width: 1100, height: 750 }
      const window = registerFakeWindow({
        kind: 'workspace',
        restore: 'window-list',
        windowKey: 'ws-moved',
        bounds: createdBounds
      })

      vi.useFakeTimers()
      try {
        window.bounds = { x: 2100, y: 90, width: 1100, height: 750 }
        window.emit('move')
        if (moveSaved) {
          vi.advanceTimersByTime(10)
        }
        // A user zoom on macOS leaves getNormalBounds() at the creation frame.
        window.maximized = true
        window.getNormalBounds = () => ({ ...createdBounds })
        window.bounds = { ...DISPLAY_SECONDARY.workArea }
        window.emit('maximize')
        coordinator.freezeAndFlushForQuit()
      } finally {
        vi.useRealTimers()
      }

      const persisted = await new WindowListPersistence(windowListFilePath(profileDir)).read()
      const record = persisted.find((entry) => entry.windowKey === 'ws-moved')
      expect(record?.bounds).toEqual(expected)
      expect(record?.display?.id).toBe(2)
      expect(record?.maximized).toBe(true)
    }
  )

  it('follows an already maximized window across displays without shrinking it', async () => {
    const small = { x: 1920, y: 0, width: 1024, height: 700 }
    screenState.displays = [
      DISPLAY_PRIMARY,
      { id: 2, bounds: small, workArea: small, scaleFactor: 1 }
    ]
    coordinator = new AppWindowListCoordinator({ yieldAfterPaint: () => Promise.resolve() })
    await coordinator.initialize(profileDir)
    const created = { x: 100, y: 80, width: 1300, height: 760 }
    const window = registerFakeWindow({
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'ws-followed',
      bounds: created
    })
    window.maximized = true
    window.emit('maximize')
    const savedAfterMoveTo = async (bounds: typeof small): Promise<unknown> => {
      window.bounds = { ...bounds }
      window.emit('move')
      coordinator?.freezeAndFlushForQuit()
      coordinator?.resumeAfterQuitAborted()
      const [record] = await new WindowListPersistence(windowListFilePath(profileDir)).read()
      return { bounds: record?.bounds, display: record?.display?.id }
    }

    expect(await savedAfterMoveTo(small)).toEqual({ bounds: small, display: 2 })
    const displays = screenState.displays
    screenState.displays = [DISPLAY_PRIMARY]
    expect(await savedAfterMoveTo(DISPLAY_PRIMARY.bounds)).toEqual({ bounds: small, display: 2 })
    screenState.displays = displays
    expect(await savedAfterMoveTo(DISPLAY_PRIMARY.bounds)).toEqual({ bounds: created, display: 1 })
  })

  it('reopens a window wider than its new display on that display', async () => {
    const wide = { x: 0, y: 0, width: 3440, height: 1440 }
    const small = { x: -1280, y: 0, width: 1280, height: 800 }
    screenState.displays = [
      { id: 1, bounds: wide, workArea: wide, scaleFactor: 1 },
      { id: 2, bounds: small, workArea: small, scaleFactor: 2 }
    ]
    coordinator = new AppWindowListCoordinator({
      yieldAfterPaint: () => Promise.resolve(),
      platform: 'darwin'
    })
    await coordinator.initialize(profileDir)
    const window = registerFakeWindow({
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'ws-wide',
      bounds: { x: 100, y: 80, width: 2800, height: 900 }
    })
    window.maximized = true
    window.bounds = { ...small }
    window.emit('maximize')
    coordinator.freezeAndFlushForQuit()

    const persisted = await new WindowListPersistence(windowListFilePath(profileDir)).read()
    const [restored] = planWindowRestore(persisted, { platform: 'darwin' }).secondaries
    expect(restored?.bounds).toEqual(small)
    expect(restored?.display?.id).toBe(2)
  })

  it('keeps the last closed main record when closing with X before quit without bringing back closed secondaries', async () => {
    const file = windowListFilePath(profileDir)
    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      yieldAfterPaint: () => Promise.resolve(),
      platform: 'darwin'
    })
    await coordinator.initialize(profileDir)

    const mainWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 90, y: 70, width: 1320, height: 840 },
      maximized: true
    })
    const secondaryWin = registerFakeWindow({
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'ws-closed',
      bounds: { x: 160, y: 120, width: 900, height: 650 }
    })

    // User closes secondary and main with X; teardown emits unmaximize/shrink/leave-full-screen before closed.
    secondaryWin.close()
    mainWin.emit('close')
    mainWin.maximized = false
    mainWin.bounds = { x: 0, y: 0, width: 600, height: 400 }
    mainWin.emit('unmaximize')
    mainWin.close()
    coordinator.freezeAndFlushForQuit()

    const persisted = await new WindowListPersistence(file).read()
    expect(persisted).toEqual([
      {
        windowKey: 'main',
        kind: 'main',
        bounds: { x: 90, y: 70, width: 1320, height: 840 },
        display: { id: 1, bounds: DISPLAY_PRIMARY.bounds, scaleFactor: 2 },
        maximized: true
      }
    ])

    // Same guard for full-screen teardown (leave-full-screen emitted between close and closed).
    coordinator.dispose()
    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      yieldAfterPaint: () => Promise.resolve(),
      platform: 'darwin'
    })
    await coordinator.initialize(profileDir)
    const fsMain = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 110, y: 80, width: 1280, height: 820 },
      fullScreen: true
    })
    fsMain.emit('close')
    fsMain.fullScreen = false
    fsMain.emit('leave-full-screen')
    fsMain.close()
    coordinator.freezeAndFlushForQuit()

    expect(await new WindowListPersistence(file).read()).toEqual([
      {
        windowKey: 'main',
        kind: 'main',
        bounds: { x: 110, y: 80, width: 1280, height: 820 },
        display: { id: 1, bounds: DISPLAY_PRIMARY.bounds, scaleFactor: 2 },
        fullScreen: true
      }
    ])
  })
})
