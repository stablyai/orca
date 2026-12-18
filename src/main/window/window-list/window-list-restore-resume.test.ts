import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Display } from 'electron'

type FakeDisplay = Pick<Display, 'id' | 'bounds' | 'workArea' | 'scaleFactor'>

const DISPLAY_PRIMARY: FakeDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 25, width: 1920, height: 1055 },
  scaleFactor: 2
}

vi.mock('electron', () => ({
  app: { on: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  screen: {
    getAllDisplays: () => [DISPLAY_PRIMARY],
    getDisplayMatching: () => DISPLAY_PRIMARY
  }
}))

import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind,
  type AppWindowRestore
} from '../app-window-registry'
import { AppWindowListCoordinator } from './app-window-list-coordinator'
import { WindowListPersistence, windowListFilePath } from './window-list-persistence'
import {
  PERSISTED_WINDOW_LIST_VERSION,
  type PlannedSecondaryRestoreWindow
} from './window-list-types'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../runtime/window-ownership/window-ownership-validation'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf
} from '../../../shared/window-ownership/window-claims'

let nextWebContentsId = 500

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  isDestroyed = (): boolean => this.destroyed
}

class FakeBrowserWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  visible = false
  bounds: { x: number; y: number; width: number; height: number }

  constructor(bounds: { x: number; y: number; width: number; height: number }) {
    super()
    this.bounds = { ...bounds }
  }

  isDestroyed = (): boolean => this.destroyed
  isMaximized = (): boolean => false
  isFullScreen = (): boolean => false
  isMinimized = (): boolean => false
  isVisible = (): boolean => this.visible
  getBounds = () => ({ ...this.bounds })
  getNormalBounds = () => ({ ...this.bounds })

  paint(): void {
    this.visible = true
    this.emit('ready-to-show')
  }

  close(): void {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function asBrowserWindow(win: FakeBrowserWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on FakeBrowserWindow
  return win as unknown as BrowserWindow
}

function registerFakeWindow(options: {
  kind: AppWindowKind
  restore: AppWindowRestore
  windowKey?: string
  bounds: { x: number; y: number; width: number; height: number }
}): FakeBrowserWindow {
  const win = new FakeBrowserWindow(options.bounds)
  registerAppWindow(asBrowserWindow(win), {
    kind: options.kind,
    restore: options.restore,
    windowKey: options.windowKey
  })
  return win
}

describe('window list restore resume after cancelled quit (Row 93)', () => {
  let profileDir: string
  let coordinator: AppWindowListCoordinator | null = null

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    profileDir = mkdtempSync(join(tmpdir(), 'topo-window-list-resume-'))
  })

  afterEach(() => {
    coordinator?.dispose()
    coordinator = null
    resetAppWindowRegistryForTests()
    rmSync(profileDir, { recursive: true, force: true })
  })

  it('resumes the remaining restore plan after quit is cancelled mid-restore and re-enables persistence', async () => {
    const file = windowListFilePath(profileDir)
    writeFileSync(
      file,
      JSON.stringify(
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
            },
            {
              windowKey: 'ws-1',
              kind: 'workspace',
              bounds: { x: 160, y: 120, width: 1000, height: 700 },
              display: { id: 1 },
              parentWindowKey: 'proj-1',
              payload: { workspace: 'wt-1' }
            }
          ]
        },
        null,
        2
      ),
      'utf-8'
    )

    coordinator = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5_000,
      yieldAfterPaint: () => Promise.resolve()
    })
    await coordinator.initialize(profileDir)

    const openedKeys: string[] = []
    const openedWindows = new Map<string, FakeBrowserWindow>()
    const openSecondary = (planned: PlannedSecondaryRestoreWindow): BrowserWindow => {
      openedKeys.push(planned.windowKey)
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

    const onComplete = vi.fn()
    const restorePromise = coordinator.restoreSecondaryWindowsAfterPrimary(
      asBrowserWindow(primaryWin),
      { onComplete }
    )

    // Primary paints and proj-1 opens, then quit fires before proj-1 paints or ws-1 opens.
    primaryWin.paint()
    await vi.waitFor(() => expect(openedKeys).toEqual(['proj-1']))

    coordinator.freezeAndFlushForQuit()
    const abortedResult = await restorePromise
    expect(abortedResult.aborted).toBe(true)
    expect(abortedResult.restoredKeys).toEqual(['proj-1'])
    expect(abortedResult.skippedKeys).toEqual(['ws-1'])
    expect(onComplete).not.toHaveBeenCalled()

    // While frozen, disk still retains ws-1 (not clobbered).
    const persistedWhileFrozen = await new WindowListPersistence(file).read()
    expect(persistedWhileFrozen.map((entry) => entry.windowKey)).toEqual(['main', 'proj-1', 'ws-1'])

    // Quit is cancelled: coordinator resumes only the remaining secondary (ws-1), does not re-open proj-1.
    coordinator.resumeAfterQuitAborted()
    await vi.waitFor(() => expect(openedKeys).toEqual(['proj-1', 'ws-1']))
    openedWindows.get('ws-1')?.paint()

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))

    // Persistence must be active again: closing ws-1 persists the updated window list to disk.
    openedWindows.get('ws-1')?.close()
    await vi.waitFor(async () => {
      const persistedAfterClose = await new WindowListPersistence(file).read()
      expect(persistedAfterClose.map((entry) => entry.windowKey)).toEqual(['main', 'proj-1'])
    })
  })

  it('resumes restore when quit is cancelled before primary paints and persists later changes', async () => {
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
            windowKey: 'proj-early',
            kind: 'project',
            bounds: { x: 100, y: 80, width: 1200, height: 800 },
            display: { id: 1 },
            payload: { project: 'repo-early' }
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
    await coordinator.initialize(profileDir)

    const openedWindows = new Map<string, FakeBrowserWindow>()
    coordinator.registerSecondaryWindowOpener('project', (planned) => {
      const win = registerFakeWindow({
        kind: planned.kind,
        restore: 'window-list',
        windowKey: planned.windowKey,
        bounds: planned.bounds ?? { x: 100, y: 80, width: 1200, height: 800 }
      })
      openedWindows.set(planned.windowKey, win)
      return asBrowserWindow(win)
    })

    const primaryWin = registerFakeWindow({
      kind: 'main',
      restore: 'window-list',
      bounds: { x: 40, y: 40, width: 1400, height: 900 }
    })

    const restorePromise = coordinator.restoreSecondaryWindowsAfterPrimary(
      asBrowserWindow(primaryWin)
    )
    coordinator.freezeAndFlushForQuit()
    const aborted = await restorePromise
    expect(aborted.aborted).toBe(true)

    coordinator.resumeAfterQuitAborted()
    primaryWin.paint()
    await vi.waitFor(() => expect(openedWindows.has('proj-early')).toBe(true))
    openedWindows.get('proj-early')?.paint()

    // Once resumed restore completes, later closes persist normally.
    await vi.waitFor(async () => {
      const persisted = await new WindowListPersistence(file).read()
      expect(persisted.map((entry) => entry.windowKey)).toEqual(['main', 'proj-early'])
    })

    openedWindows.get('proj-early')?.close()
    await vi.waitFor(async () => {
      const persisted = await new WindowListPersistence(file).read()
      expect(persisted.map((entry) => entry.windowKey)).toEqual(['main'])
    })
  })

  it('waits for prepareRestore before planning when the startup read resolves after restore is requested', async () => {
    const hostId = 'local'
    const repoId = 'repo-race'
    const file = windowListFilePath(profileDir)
    writeFileSync(
      file,
      JSON.stringify(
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
              windowKey: 'proj-race',
              kind: 'project',
              bounds: { x: 100, y: 80, width: 1200, height: 800 },
              display: { id: 1 },
              payload: {
                v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
                claims: [{ kind: 'project', hostId, repoId }],
                view: { activeWorkspace: null, activeRepoId: repoId }
              }
            }
          ]
        },
        null,
        2
      ),
      'utf-8'
    )

    const originalRead = WindowListPersistence.prototype.read
    let releaseRead!: () => void
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const readSpy = vi
      .spyOn(WindowListPersistence.prototype, 'read')
      .mockImplementationOnce(async function (this: WindowListPersistence) {
        const records = await originalRead.call(this)
        await readGate
        return records
      })

    try {
      const openedWindows = new Map<string, FakeBrowserWindow>()
      const noopPorts = createNoopWindowOwnershipPorts()
      const ownership = new WindowOwnershipService({
        windows: {
          ...noopPorts.windows,
          listRegisteredWindowKeys: () => ['main', ...openedWindows.keys()]
        },
        catalog: {
          ...noopPorts.catalog,
          getRestoreCatalogSnapshot: () => ({
            registeredProjects: new Set([projectIdentityOf(hostId, repoId)]),
            existingFolderWorkspaces: new Set()
          })
        }
      })

      coordinator = new AppWindowListCoordinator({
        saveDebounceMs: 10,
        firstPaintFallbackMs: 5_000,
        yieldAfterPaint: () => Promise.resolve()
      })
      coordinator.registerRestoreFilter((record) => {
        const restored = ownership.getRestoredWindowRecord(record.windowKey)
        if (!restored || restored.kind !== record.kind) {
          return { restorable: false }
        }
        return { restorable: true, payload: restored.payload }
      })
      coordinator.registerSecondaryWindowOpener('project', (planned) => {
        const win = registerFakeWindow({
          kind: planned.kind,
          restore: 'window-list',
          windowKey: planned.windowKey,
          bounds: planned.bounds ?? { x: 100, y: 80, width: 1200, height: 800 }
        })
        openedWindows.set(planned.windowKey, win)
        return asBrowserWindow(win)
      })

      const windowListReady = coordinator.initialize(profileDir)
      void ownership.beginRestore(windowListReady)

      const primaryWin = registerFakeWindow({
        kind: 'main',
        restore: 'window-list',
        bounds: { x: 40, y: 40, width: 1400, height: 900 }
      })
      primaryWin.paint()

      const restorePromise = coordinator.restoreSecondaryWindowsAfterPrimary(
        asBrowserWindow(primaryWin),
        {
          prepareRestore: () => ownership.claimsReady,
          onComplete: async () => {
            await ownership.finishRestore()
          }
        }
      )

      // Resolve the startup read after restore has been requested so the planner races beginRestore.
      releaseRead()

      await vi.waitFor(() => expect(openedWindows.has('proj-race')).toBe(true))
      const persistedBeforeSecondaryPaint = await new WindowListPersistence(file).read()
      expect(persistedBeforeSecondaryPaint.map((entry) => entry.windowKey)).toEqual([
        'main',
        'proj-race'
      ])

      openedWindows.get('proj-race')?.paint()
      const result = await restorePromise
      expect(result.aborted).toBe(false)
      expect(result.restoredKeys).toEqual(['proj-race'])
      expect(ownership.claimsSnapshot().claims.map((entry) => entry.windowKey)).toEqual([
        'proj-race'
      ])

      const persisted = await new WindowListPersistence(file).read()
      expect(persisted.map((entry) => entry.windowKey)).toEqual(['main', 'proj-race'])
    } finally {
      readSpy.mockRestore()
    }
  })

  it('keeps startup restore barrier work constant across 10 and 100 saved pop-outs', async () => {
    const measureStartupRestore = async (savedPopOuts: number) => {
      resetAppWindowRegistryForTests()
      const runDir = mkdtempSync(join(profileDir, `scale-${savedPopOuts}-`))
      const hostId = 'local'
      const repoIds = Array.from({ length: savedPopOuts }, (_, index) => `repo-${index}`)
      writeFileSync(
        windowListFilePath(runDir),
        JSON.stringify(
          {
            version: PERSISTED_WINDOW_LIST_VERSION,
            windows: [
              {
                windowKey: 'main',
                kind: 'main',
                bounds: { x: 40, y: 40, width: 1400, height: 900 },
                display: { id: 1 }
              },
              ...repoIds.map((repoId, index) => ({
                windowKey: `proj-${index}`,
                kind: 'project',
                bounds: { x: 100, y: 80, width: 1200, height: 800 },
                display: { id: 1 },
                payload: {
                  v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
                  claims: [{ kind: 'project', hostId, repoId }],
                  view: { activeWorkspace: null, activeRepoId: repoId }
                }
              }))
            ]
          },
          null,
          2
        ),
        'utf-8'
      )

      const originalRead = WindowListPersistence.prototype.read
      let fileReads = 0
      let prepareRestoreCalls = 0
      let catalogSnapshots = 0
      let filterCalls = 0

      const readSpy = vi
        .spyOn(WindowListPersistence.prototype, 'read')
        .mockImplementation(async function (this: WindowListPersistence) {
          fileReads += 1
          return await originalRead.call(this)
        })

      const runCoordinator = new AppWindowListCoordinator({
        saveDebounceMs: 10,
        firstPaintFallbackMs: 5_000,
        yieldAfterPaint: () => Promise.resolve()
      })

      try {
        const openedWindows = new Map<string, FakeBrowserWindow>()
        const noopPorts = createNoopWindowOwnershipPorts()
        const registeredProjects = new Set(
          repoIds.map((repoId) => projectIdentityOf(hostId, repoId))
        )
        const ownership = new WindowOwnershipService({
          windows: {
            ...noopPorts.windows,
            listRegisteredWindowKeys: () => ['main', ...openedWindows.keys()]
          },
          catalog: {
            ...noopPorts.catalog,
            getRestoreCatalogSnapshot: () => {
              catalogSnapshots += 1
              return {
                registeredProjects,
                existingFolderWorkspaces: new Set()
              }
            }
          }
        })

        runCoordinator.registerRestoreFilter((record) => {
          filterCalls += 1
          const restored = ownership.getRestoredWindowRecord(record.windowKey)
          if (!restored || restored.kind !== record.kind) {
            return { restorable: false }
          }
          return { restorable: true, payload: restored.payload }
        })
        runCoordinator.registerSecondaryWindowOpener('project', (planned) => {
          const win = registerFakeWindow({
            kind: planned.kind,
            restore: 'window-list',
            windowKey: planned.windowKey,
            bounds: planned.bounds ?? { x: 100, y: 80, width: 1200, height: 800 }
          })
          openedWindows.set(planned.windowKey, win)
          win.paint()
          return asBrowserWindow(win)
        })

        const windowListReady = runCoordinator.initialize(runDir)
        void ownership.beginRestore(windowListReady)

        const primaryWin = registerFakeWindow({
          kind: 'main',
          restore: 'window-list',
          bounds: { x: 40, y: 40, width: 1400, height: 900 }
        })
        primaryWin.paint()

        const result = await runCoordinator.restoreSecondaryWindowsAfterPrimary(
          asBrowserWindow(primaryWin),
          {
            prepareRestore: () => {
              prepareRestoreCalls += 1
              return ownership.claimsReady
            },
            onComplete: async () => {
              await ownership.finishRestore()
            }
          }
        )

        return {
          aborted: result.aborted,
          fileReads,
          prepareRestoreCalls,
          catalogSnapshots,
          filterCalls,
          restoredCount: result.restoredKeys.length
        }
      } finally {
        readSpy.mockRestore()
        runCoordinator.dispose()
      }
    }

    expect(await measureStartupRestore(10)).toEqual({
      aborted: false,
      fileReads: 1,
      prepareRestoreCalls: 1,
      catalogSnapshots: 1,
      filterCalls: 10,
      restoredCount: 10
    })

    expect(await measureStartupRestore(100)).toEqual({
      aborted: false,
      fileReads: 1,
      prepareRestoreCalls: 1,
      catalogSnapshots: 1,
      filterCalls: 100,
      restoredCount: 100
    })
  })
})
