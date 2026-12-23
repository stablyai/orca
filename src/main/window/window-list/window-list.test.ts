import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  serializePersistedWindowList,
  windowListFilePath
} from './window-list-persistence'
import { planWindowRestore } from './window-list-restore-plan'
import {
  PERSISTED_WINDOW_LIST_VERSION,
  type PersistedWindowRecord,
  type PlannedSecondaryRestoreWindow
} from './window-list-types'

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

function isPayloadObject(payload: unknown): payload is Record<string, unknown> {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
}

function readRecordField(payload: unknown, key: string): unknown {
  if (!isPayloadObject(payload)) {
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

  it('drops the folds an older version saved for a project window without showing them', () => {
    const ui = { collapsedGroups: ['project:repo:a', 'project-group:g', 'lineage:local|a::/w'] }
    const record = (kind: 'project' | 'workspace') => ({
      windowKey: `win-${kind}`,
      kind,
      bounds: null,
      display: null,
      ui
    })
    const windows = [record('project'), record('workspace')]
    const folds = (raw: unknown) =>
      parsePersistedWindowList(raw).map((saved) => saved.ui?.collapsedGroups)

    expect(folds({ version: PERSISTED_WINDOW_LIST_VERSION, windows })).toEqual([
      ['lineage:local|a::/w'],
      ui.collapsedGroups
    ])
    expect(folds(JSON.parse(serializePersistedWindowList(windows)))).toEqual([
      ui.collapsedGroups,
      ui.collapsedGroups
    ])
  })

  it('restores primary first, then secondaries one at a time after first paint, parents before children, and prunes disk state', async () => {
    const file = windowListFilePath(profileDir)
    writeFileSync(
      file,
      JSON.stringify({
        version: PERSISTED_WINDOW_LIST_VERSION,
        windows: [
          {
            windowKey: 'ws-child',
            kind: 'workspace',
            bounds: { x: 200, y: 120, width: 960, height: 700 },
            display: { id: 1 },
            parentWindowKey: 'proj-parent',
            payload: { workspace: 'wt-child' }
          },
          {
            windowKey: 'ws-gone',
            kind: 'workspace',
            bounds: { x: 240, y: 140, width: 960, height: 700 },
            display: { id: 1 },
            payload: { workspace: 'deleted' }
          },
          {
            windowKey: 'proj-parent',
            kind: 'project',
            bounds: { x: 100, y: 80, width: 1200, height: 800 },
            display: { id: 1 },
            payload: { project: 'repo-parent' }
          },
          {
            windowKey: 'main',
            kind: 'main',
            bounds: { x: 40, y: 40, width: 1400, height: 900 },
            display: { id: 1 }
          }
        ]
      }),
      'utf-8'
    )

    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5_000,
      yieldAfterPaint: () => Promise.resolve(),
      platform: 'darwin'
    })
    await coordinator.initialize(profileDir)
    coordinator.registerRestoreFilter((record) =>
      readRecordField(record.payload, 'workspace') === 'deleted'
        ? { restorable: false }
        : { restorable: true }
    )

    const openedOrder: string[] = []
    const openedWindows = new Map<string, FakeBrowserWindow>()
    const openSecondary = (planned: PlannedSecondaryRestoreWindow): BrowserWindow => {
      openedOrder.push(planned.windowKey)
      const win = registerFakeWindow({
        kind: planned.kind,
        restore: 'window-list',
        windowKey: planned.windowKey,
        bounds: planned.bounds ?? { x: 120, y: 120, width: 1000, height: 700 }
      })
      openedWindows.set(planned.windowKey, win)
      return asBrowserWindow(win)
    }
    coordinator.registerSecondaryWindowOpener('project', openSecondary)
    coordinator.registerSecondaryWindowOpener('workspace', openSecondary)

    const primaryWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 40, y: 40, width: 1400, height: 900 }
    })

    const restorePromise = coordinator.restoreSecondaryWindowsAfterPrimary(
      asBrowserWindow(primaryWin)
    )

    // No secondary may open before primary reaches first paint.
    await Promise.resolve()
    await Promise.resolve()
    expect(openedOrder).toEqual([])

    // Primary paints -> only the parent project window opens first.
    primaryWin.paint()
    await vi.waitFor(() => expect(openedOrder).toEqual(['proj-parent']))

    // Child workspace window must wait for proj-parent's first paint before opening.
    await Promise.resolve()
    await Promise.resolve()
    expect(openedOrder).toEqual(['proj-parent'])

    openedWindows.get('proj-parent')?.paint()
    await vi.waitFor(() => expect(openedOrder).toEqual(['proj-parent', 'ws-child']))

    openedWindows.get('ws-child')?.paint()
    const result = await restorePromise
    expect(result).toEqual({
      restoredKeys: ['proj-parent', 'ws-child'],
      failedKeys: [],
      skippedKeys: [],
      aborted: false
    })

    // Reconciled disk state now drops ws-gone and keeps payloads for restored windows.
    const persistedAfterRestore = await new WindowListPersistence(file).read()
    expect(persistedAfterRestore.map((entry) => entry.windowKey)).toEqual([
      'main',
      'proj-parent',
      'ws-child'
    ])
    expect(persistedAfterRestore[1]?.payload).toEqual({ project: 'repo-parent' })
    expect(persistedAfterRestore[2]?.payload).toEqual({ workspace: 'wt-child' })
    expect(persistedAfterRestore[2]?.parentWindowKey).toBe('proj-parent')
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

  it('orders explicit parentWindowKey edges safely (including cycles) and allows macOS fullscreen on distinct displays', () => {
    const plan = planWindowRestore(
      [
        {
          windowKey: 'ws-b',
          kind: 'workspace',
          bounds: { x: 2000, y: 100, width: 1000, height: 700 },
          display: { id: 2 },
          fullScreen: true,
          parentWindowKey: 'ws-a'
        },
        {
          windowKey: 'ws-a',
          kind: 'workspace',
          bounds: { x: 2050, y: 120, width: 1000, height: 700 },
          display: { id: 2 },
          fullScreen: true
        },
        {
          windowKey: 'main',
          kind: 'main',
          bounds: { x: 40, y: 40, width: 1400, height: 900 },
          display: { id: 1 },
          fullScreen: true
        }
      ],
      { platform: 'darwin' }
    )

    expect(plan.primary?.fullScreen).toBe(true)
    expect(plan.secondaries.map((entry) => entry.windowKey)).toEqual(['ws-a', 'ws-b'])
    // Display 2 is distinct from primary's Display 1, so ws-a keeps fullscreen while ws-b on Display 2 downgrades.
    expect(plan.secondaries[0]?.fullScreen).toBe(true)
    expect(plan.secondaries[1]?.fullScreen).toBe(false)

    // Cycles break deterministically without dropping entries.
    const cyclic = planWindowRestore([
      {
        windowKey: 'ws-1',
        kind: 'workspace',
        bounds: { x: 100, y: 100, width: 900, height: 600 },
        display: { id: 1 },
        parentWindowKey: 'ws-2'
      },
      {
        windowKey: 'ws-2',
        kind: 'workspace',
        bounds: { x: 120, y: 120, width: 900, height: 600 },
        display: { id: 1 },
        parentWindowKey: 'ws-1'
      }
    ])
    expect(cyclic.secondaries.map((entry) => entry.windowKey)).toEqual(['ws-1', 'ws-2'])
  })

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

  it('allows opening primary synchronously before async initialize finishes without clobbering saved secondaries', async () => {
    const file = windowListFilePath(profileDir)
    writeFileSync(
      file,
      JSON.stringify({
        version: PERSISTED_WINDOW_LIST_VERSION,
        windows: [
          {
            windowKey: 'main',
            kind: 'main',
            bounds: { x: 40, y: 40, width: 1400, height: 900 },
            display: { id: 1 }
          },
          {
            windowKey: 'proj-async',
            kind: 'project',
            bounds: { x: 100, y: 80, width: 1200, height: 800 },
            display: { id: 1 },
            payload: { project: 'repo-async' }
          }
        ]
      }),
      'utf-8'
    )

    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5_000,
      yieldAfterPaint: () => Promise.resolve()
    })
    // Do not await initialize before creating the primary window.
    void coordinator.initialize(profileDir)
    const opened: string[] = []
    coordinator.registerSecondaryWindowOpener('project', (planned) => {
      opened.push(planned.windowKey)
      const win = registerFakeWindow({
        kind: planned.kind,
        restore: 'window-list',
        windowKey: planned.windowKey,
        bounds: planned.bounds ?? { x: 100, y: 80, width: 1200, height: 800 }
      })
      win.paint()
      return asBrowserWindow(win)
    })

    const primaryWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 40, y: 40, width: 1400, height: 900 }
    })
    primaryWin.paint()

    const result = await coordinator.restoreSecondaryWindowsAfterPrimary(
      asBrowserWindow(primaryWin)
    )
    expect(result.restoredKeys).toEqual(['proj-async'])
    expect(opened).toEqual(['proj-async'])
  })

  it('orders restored secondary windows project -> bot -> workspace -> tab', () => {
    const records: PersistedWindowRecord[] = [
      {
        windowKey: 'main',
        kind: 'main',
        bounds: { x: 0, y: 0, width: 1200, height: 800 },
        display: { id: 1 }
      },
      {
        windowKey: 'tab-1',
        kind: 'tab',
        bounds: { x: 40, y: 40, width: 800, height: 600 },
        display: { id: 1 }
      },
      {
        windowKey: 'ws-1',
        kind: 'workspace',
        bounds: { x: 60, y: 60, width: 1000, height: 720 },
        display: { id: 1 }
      },
      {
        windowKey: 'bot-1',
        kind: 'bot',
        bounds: { x: 80, y: 80, width: 1100, height: 760 },
        display: { id: 1 }
      },
      {
        windowKey: 'proj-1',
        kind: 'project',
        bounds: { x: 20, y: 20, width: 1200, height: 800 },
        display: { id: 1 }
      }
    ]
    const plan = planWindowRestore(records, {
      supportedSecondaryKinds: new Set(['project', 'bot', 'workspace', 'tab'])
    })
    expect(plan.secondaries.map((entry) => entry.kind)).toEqual([
      'project',
      'bot',
      'workspace',
      'tab'
    ])
  })

  it('persists updated kind metadata when a sidebar window changes primary claim kind and honors filter kind overrides on restore', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'orca-window-list-kind-sync-'))
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    try {
      await coordinator.initialize(profileDir)
      const mainWin = new FakeBrowserWindow({ x: 0, y: 0, width: 1200, height: 800 })
      const secondaryWin = new FakeBrowserWindow({ x: 100, y: 100, width: 960, height: 700 })
      registerAppWindow(asBrowserWindow(mainWin), {
        kind: 'main',
        restore: 'window-list',
        windowKey: 'main'
      })
      registerAppWindow(asBrowserWindow(secondaryWin), {
        kind: 'bot',
        restore: 'window-list',
        windowKey: 'win-mixed'
      })

      coordinator.setWindowPayload('win-mixed', { v: 1 }, { kind: 'workspace' })
      expect(coordinator.snapshot().find((row) => row.windowKey === 'win-mixed')?.kind).toBe(
        'workspace'
      )

      const plan = planWindowRestore(
        [
          {
            windowKey: 'win-mixed',
            kind: 'bot',
            bounds: { x: 100, y: 100, width: 960, height: 700 },
            display: { id: 1 }
          }
        ],
        {
          supportedSecondaryKinds: new Set(['project', 'bot', 'workspace', 'tab']),
          filter: () => ({ restorable: true, kind: 'workspace', payload: { v: 1 } })
        }
      )
      expect(plan.secondaries).toHaveLength(1)
      expect(plan.secondaries[0].kind).toBe('workspace')
    } finally {
      coordinator.dispose()
      rmSync(profileDir, { recursive: true, force: true })
    }
  })
})
