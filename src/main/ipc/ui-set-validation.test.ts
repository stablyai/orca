import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { DEFAULT_ON_STATUS_BAR_FLAGS } from '#shared/status-bar/status-bar-defaults'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { LoadedCohortMigrationOperations } from '../persistence/loading-store/profile-loading/loaded-cohort-migrations'
import { LoadedStateParsingOperations } from '../persistence/loading-store/profile-loading/loaded-state-parsing'
import { ONE_SHOT_MIGRATION_MARKERS } from '../persistence/loading-store/profile-loading/new-profile-cohort-seeds'
import { StoreRuntimeState } from '../persistence/loading-store/store-runtime-state'
import {
  closeTestStores,
  createStore,
  dataFile,
  readPersistedStateJson,
  testState,
  writePersistedStateJson
} from '../persistence/persistence-test-harness'
import { registerBackendUiChromeBridge } from './runtime-client/backend-ui-chrome-bridge'
import { applyMainWindowUIUpdate } from './shared-ui-handlers'
import { registerUIHandlers, type SecondaryWindowUIStore } from './ui'

const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const mockState: {
  senderWindow: { windowKey: string; kind: 'main' | 'workspace'; webContentsId: number } | null
  wslHeld: boolean
  rebuildAppMenuCalls: number
} = {
  senderWindow: null,
  wslHeld: false,
  rebuildAppMenuCalls: 0
}

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  nativeTheme: { themeSource: 'system' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8')
  },
  ipcMain: {
    handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandlers.set(ch, fn)
    },
    removeHandler: (ch: string) => {
      ipcHandlers.delete(ch)
    },
    on: vi.fn(),
    removeAllListeners: vi.fn()
  }
}))
vi.mock('../window/app-window-registry', () => ({
  windowOfSender: () => mockState.senderWindow,
  fullAppWindows: () => [],
  senderIs: () => false
}))
vi.mock('../window/app-window-routing', () => ({
  resolveSenderWindow: () => null,
  sendToMainWindow: vi.fn(),
  sendToSenderWindow: vi.fn()
}))
vi.mock('../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: () => {
    mockState.rebuildAppMenuCalls += 1
  }
}))
vi.mock('../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold', () => ({
  isWslMoveWindowWriteHeld: () => mockState.wslHeld
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

let root = ''
const fakeEvent = { sender: { id: 7 } }
const VALID_PET = {
  id: 'pet-1',
  label: 'Pixel Cat',
  fileName: 'pet-1.png',
  mimeType: 'image/png',
  kind: 'bundle' as const,
  sprite: {
    frameWidth: 32,
    frameHeight: 32,
    columns: 4,
    rows: 2,
    sheetWidth: 128,
    sheetHeight: 64,
    fps: 8,
    defaultAnimation: 'idle',
    animations: { idle: { row: 0, frames: 4, frameDurationsMs: [120, 120, 120, 120] } }
  },
  spriteFps: 8
}

function createWindowUiStore(): SecondaryWindowUIStore & {
  records: Map<string, Record<string, unknown>>
  order: string[]
} {
  const records = new Map<string, Record<string, unknown>>()
  const order: string[] = []
  return {
    records,
    order,
    get: (key) => records.get(key),
    seed: (key, base) => {
      order.push('seed')
      const next = { ...base }
      records.set(key, next)
      return next
    },
    update: (key, patch) => {
      order.push('update')
      const next = { ...records.get(key), ...patch }
      records.set(key, next)
      return next
    }
  }
}

function loadAuthority() {
  const rt = new StoreRuntimeState({ dataFile: dataFile() })
  const loaded = new LoadedStateParsingOperations(
    rt,
    new LoadedCohortMigrationOperations(rt)
  ).loadFromAuthority(readPersistedStateJson())
  return { rt, loaded }
}

function seedProfileUi(uiPatch: Record<string, unknown>, rawUiExtraJson = ''): void {
  const defaults = getDefaultPersistedState(testState.dir)
  const baseUi = {
    ...defaults.ui,
    ...ONE_SHOT_MIGRATION_MARKERS.ui,
    ...DEFAULT_ON_STATUS_BAR_FLAGS,
    ...uiPatch
  }
  const uiJson = JSON.stringify(baseUi)
  const patchedUiJson = rawUiExtraJson ? `${uiJson.slice(0, -1)},${rawUiExtraJson}}` : uiJson
  const rootJson = JSON.stringify({
    ...defaults,
    settings: { ...defaults.settings, ...ONE_SHOT_MIGRATION_MARKERS.settings },
    ui: '__UI_PLACEHOLDER__'
  }).replace('"__UI_PLACEHOLDER__"', patchedUiJson)
  writePersistedStateJson(dataFile(), rootJson)
}

describe('ui:set validation and UI load recovery (STA-6266 PR 2)', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-ui-set-'))
    testState.dir = join(root, 'profile')
    mkdirSync(testState.dir, { recursive: true })
    ipcHandlers.clear()
    mockState.senderWindow = null
    mockState.wslHeld = false
    mockState.rebuildAppMenuCalls = 0
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  })

  it('rejects malformed, mixed, unknown, non-plain, reserved, and main-only ui:set payloads without persisting', async () => {
    const store = createStore()
    await applyMainWindowUIUpdate(store, {
      sidebarWidth: 310,
      uiZoomLevel: 0.5,
      activeView: 'terminal',
      browserKagiSessionLink: 'https://kagi.com/search?token=keep-secret-token'
    })
    await store.flushPendingOrThrowAsync()
    const base = store.getUI()
    const sparse = Object.assign([], { length: 1 })
    const invalidPayloads: unknown[] = [
      null,
      undefined,
      ['sidebarWidth'],
      new Date(0),
      new Map([['sidebarWidth', 300]]),
      { sidebarWidth: 'corrupt-width' },
      { sidebarWidth: 0 },
      { sidebarWidth: -10 },
      { sidebarWidth: Number.NaN },
      { sidebarWidth: undefined },
      { activeView: undefined },
      { activeView: 'botTemplates' },
      { activeView: 'bogus-view' },
      { uiZoomLevel: 'huge' },
      { uiZoomLevel: Number.POSITIVE_INFINITY },
      { browserDefaultSearchEngine: 'bogus-engine' },
      { windowBounds: 'not-bounds' },
      { windowBounds: { x: 0, y: 0, width: 0, height: 600 } },
      { windowBounds: { x: 0, y: 0, width: 800, height: -5 } },
      { windowBounds: { x: Number.NaN, y: 0, width: 800, height: 600 } },
      { workspaceBoardOpacity: 1.5 },
      { sidebarBotsHeight: 0 },
      { sidebarThreadsPosition: 3 },
      { groupBy: 'flat' },
      { sortBy: 'bogus' },
      { statusBarItems: ['bogus-item'] },
      { worktreeCardProperties: ['bogus-prop'] },
      { workspaceHostScope: 'bogus-host' },
      { usageMachine: 'ssh:box-1' },
      { usageMachine: 'bogus' },
      { collapsedGroups: sparse },
      { hiddenWslMovedProjectKeys: sparse },
      { botItemActivityMarks: { 'h\0b\0u': { seen: Number.NaN } } },
      { acknowledgedAgentsByPaneKey: { pane1: -1 } },
      { trustedOrcaHooks: { r1: { setup: { contentHash: 123, approvedAt: 1 } } } },
      { trustedOrcaHooks: JSON.parse('{"constructor":{"all":{"approvedAt":1}}}') },
      { customPets: [{ id: '', label: 'Bad' }] },
      { customPets: [{ ...VALID_PET, injectedExtra: true }] },
      { pendingRuntimeRepoRemovals: [{ environmentId: '', repoId: 'r1', requestedAt: 1 }] },
      { featureTipsSeenIds: ['bogus-tip'] },
      { featureInteractions: { bogusInteraction: { firstInteractedAt: 1000 } } },
      { __unknownUiKey__: 'SECRET_VALUE_MUST_NOT_LEAK' },
      { onboardingSettled: true },
      { starNagCompleted: true },
      { dashboardPopoutBounds: { x: 0, y: 0, width: 400, height: 400 } },
      { threadRecords: {} },
      { featureInteractionTelemetryBuckets: { bad: true } },
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true}}'),
      // Mixed valid + invalid must reject atomically before sidecar, secret clear, or hook trust.
      { activeView: 'settings', sidebarWidth: 'corrupt-width' },
      { browserKagiSessionLink: null, sidebarWidth: -5 },
      {
        trustedOrcaHooks: { r1: { setup: { contentHash: 'abc', approvedAt: 1000 } } },
        uiZoomLevel: Number.NaN
      }
    ]
    for (const payload of invalidPayloads) {
      let err: unknown
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: testing malformed untyped IPC payloads.
        await applyMainWindowUIUpdate(store, payload as Partial<PersistedUIState>)
      } catch (caught) {
        err = caught
      }
      expect(err).toBeInstanceOf(Error)
      expect(String(err)).not.toContain('SECRET_VALUE_MUST_NOT_LEAK')
    }
    expect(store.getUI()).toEqual(base)
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getUI().sidebarWidth).toBe(310)
    expect(reopened.getUI().uiZoomLevel).toBe(0.5)
    expect(reopened.getUI().activeView).toBe('terminal')
    expect(reopened.getUI().browserKagiSessionLink).toBe(
      'https://kagi.com/search?token=keep-secret-token'
    )
    expect(reopened.getUI().trustedOrcaHooks).toEqual({})
    expect(Object.hasOwn(reopened.getUI(), '__unknownUiKey__')).toBe(false)
  })

  it('validates secondary window patches before chrome or shared writes in both main and backend bridge', async () => {
    const store = createStore()
    const windowUIStore = createWindowUiStore()
    registerUIHandlers(store, { windowUIStore })
    const mainHandler = ipcHandlers.get('ui:set')!
    mockState.senderWindow = { windowKey: 'win-2', kind: 'workspace', webContentsId: 99 }

    await expect(
      mainHandler(fakeEvent, { uiZoomLevel: 1, browserDefaultSearchEngine: 'bogus' })
    ).rejects.toThrow('Invalid UI state update')
    await expect(
      mainHandler(fakeEvent, { sidebarWidth: 'corrupt', petVisible: false })
    ).rejects.toThrow('Invalid UI state update')
    expect(windowUIStore.records.size).toBe(0)
    expect(mockState.rebuildAppMenuCalls).toBe(0)
    expect(store.getUI().petVisible).toBeUndefined()

    await mainHandler(fakeEvent, { uiZoomLevel: -1, statusBarVisible: false, petVisible: false })
    expect(windowUIStore.records.get('win-2')?.uiZoomLevel).toBe(-1)
    expect(windowUIStore.records.get('win-2')?.statusBarVisible).toBe(false)
    expect(mockState.rebuildAppMenuCalls).toBe(1)
    expect(store.getUI().uiZoomLevel).toBe(0)
    expect(store.getUI().petVisible).toBe(false)

    // Now test backend chrome bridge secondary path: invalid mixed patch never seeds or forwards.
    const forwarded: unknown[] = []
    const bridgeWindowStore = createWindowUiStore()
    const cleanup = registerBackendUiChromeBridge({
      coreIpcForwarder: {
        invoke: async (ch, _ev, args) => {
          forwarded.push([ch, args])
          if (ch === 'ui:get') {
            return store.getUI()
          }
          return undefined
        }
      },
      nativeSettings: createDetachedNativeSettingsProjection(testState.dir),
      windowUIStore: bridgeWindowStore
    })
    try {
      const bridgeHandler = ipcHandlers.get('ui:set')!
      await expect(
        bridgeHandler(fakeEvent, { uiZoomLevel: 1, usageMachine: 'ssh:nope' })
      ).rejects.toThrow('Invalid UI state update')
      expect(bridgeWindowStore.records.size).toBe(0)
      expect(forwarded).toEqual([])

      await bridgeHandler(fakeEvent, { uiZoomLevel: 1.5, wslMovedSectionCollapsed: true })
      expect(bridgeWindowStore.records.get('win-2')?.uiZoomLevel).toBe(1.5)
      expect(forwarded).toContainEqual(['ui:set', [{ wslMovedSectionCollapsed: true }]])
    } finally {
      cleanup()
    }
  })

  it('accepts valid clears, desktop-only fields, signed zoom, negative bounds, echoes of opaque future keys, and WSL hold', async () => {
    seedProfileUi({
      botSidebarView: {
        sortBy: 'manual',
        hidePausedBots: false,
        hideSleepingWorkers: false,
        futureViewOption: { mode: 'grid' }
      },
      taskResumeState: { githubMode: 'items', futureResumeField: 'sprint-1' },
      customPets: [{ ...VALID_PET, futurePetField: { hat: 'wizard' } }],
      trustedOrcaHooks: {
        'repo-1': {
          setup: { contentHash: 'h1', approvedAt: 1000 },
          futureHookKind: { contentHash: 'h2', approvedAt: 2000 }
        }
      },
      pendingRuntimeRepoRemovals: [
        { environmentId: 'env-1', repoId: 'r-1', requestedAt: 1000, futureQueueTag: 'v2' }
      ]
    })
    const store = createStore()
    await applyMainWindowUIUpdate(store, {})
    await applyMainWindowUIUpdate(
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying retired key tolerance.
      { groupByHost: true, sidebarWidth: 340 } as Partial<PersistedUIState>
    )
    await applyMainWindowUIUpdate(store, {
      uiZoomLevel: -1.5,
      editorFontZoomLevel: -2,
      browserDefaultZoomLevel: -1,
      windowBounds: { x: -1920, y: -120, width: 1440, height: 900 },
      sidebarBotsHeight: null,
      sidebarThreadsHeight: undefined,
      browserDefaultSearchEngine: null,
      usageMachine: 'runtime:env-1',
      wslMovedSectionCollapsed: true,
      hiddenWslMovedProjectKeys: ['wsl:ubuntu:/repo'],
      rightSidebarTab: 'plugin:acme.demo/panel',
      taskResumeState: {
        ...store.getUI().taskResumeState,
        linearMode: 'views',
        linearContext: undefined
      },
      botSidebarView: {
        ...store.getUI().botSidebarView!,
        hidePausedBots: true
      },
      customPets: store.getUI().customPets,
      trustedOrcaHooks: store.getUI().trustedOrcaHooks,
      pendingRuntimeRepoRemovals: store.getUI().pendingRuntimeRepoRemovals
    })
    await applyMainWindowUIUpdate(store, { usageMachine: null })

    // Newly injected unknown nested key on the same object still rejects.
    await expect(
      applyMainWindowUIUpdate(store, {
        botSidebarView: {
          ...store.getUI().botSidebarView!,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: testing unknown nested key rejection.
          ...({ brandNewUnknown: 1 } as Record<string, unknown>)
        }
      })
    ).rejects.toThrow('Invalid UI state update: botSidebarView')

    // WSL hold suppresses normal writes and throws on appRailIntroSeen without crashing on non-object.
    mockState.wslHeld = true
    await applyMainWindowUIUpdate(store, { sidebarWidth: 420 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: testing non-object while WSL hold is active.
    await applyMainWindowUIUpdate(store, null as unknown as Partial<PersistedUIState>)
    await expect(applyMainWindowUIUpdate(store, { appRailIntroSeen: true })).rejects.toThrow(
      'Cannot record App rail intro while moving workspaces'
    )
    mockState.wslHeld = false

    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const reopened = createStore()
    const ui = reopened.getUI()
    expect(ui.sidebarWidth).toBe(340)
    expect(ui.uiZoomLevel).toBe(-1.5)
    expect(ui.windowBounds).toEqual({ x: -1920, y: -120, width: 1440, height: 900 })
    expect(ui.usageMachine).toBeNull()
    expect(ui.wslMovedSectionCollapsed).toBe(true)
    expect(ui.hiddenWslMovedProjectKeys).toEqual(['wsl:ubuntu:/repo'])
    expect(ui.rightSidebarTab).toBe('plugin:acme.demo/panel')
    expect(Object.hasOwn(ui, 'groupByHost')).toBe(false)
    expect(Reflect.get(ui.botSidebarView!, 'futureViewOption')).toEqual({ mode: 'grid' })
    expect(Reflect.get(ui.taskResumeState!, 'futureResumeField')).toBe('sprint-1')
    expect(Reflect.get(ui.customPets![0], 'futurePetField')).toEqual({ hat: 'wizard' })
  })

  it('repairs corrupt loaded UI fields while salvaging valid siblings, legacy migrations, and future keys with needsSave=false on reopen', async () => {
    seedProfileUi(
      {
        sidebarWidth: 'corrupt-width',
        sidebarOpen: false,
        uiZoomLevel: 'huge',
        browserDefaultSearchEngine: 'bogus-engine',
        windowBounds: { x: 0, y: 0, width: 0, height: 600 },
        usageMachine: 'ssh:forbidden',
        groupBy: 'flat',
        sortBy: 'corrupt-sort',
        rightSidebarTab: 'search',
        rightSidebarExplorerView: undefined,
        showDotfilesByWorktree: { wt1: true, wt2: 'bad' },
        gitGraphFiltersByWorktree: JSON.parse('{"wt1":"all","wt2":123,"constructor":"head"}'),
        statusBarItems: ['claude', 'memory', 'bogus-item'],
        acknowledgedAgentsByPaneKey: { 'pane-good': 5000, 'pane-bad': -10 },
        pendingRuntimeRepoRemovals: [
          { environmentId: 'env-1', repoId: 'r-1', requestedAt: 1000 },
          { environmentId: '', repoId: 'r-bad', requestedAt: -1 }
        ],
        trustedOrcaHooks: {
          'repo-ok': {
            setup: { contentHash: 'h1', approvedAt: 1000 },
            archive: 'corrupt',
            futureHookKind: { contentHash: 'h2', approvedAt: 2000 }
          },
          'repo-bad': 'not-an-object'
        },
        customPets: [
          { ...VALID_PET, futurePetMeta: { v: 2 } },
          { id: '', label: 'corrupt' }
        ],
        botSidebarView: {
          sortBy: 'recent',
          hidePausedBots: true,
          hideSleepingWorkers: false,
          futureSidebarViewKey: true
        },
        groupByHost: true,
        featureInteractionTelemetryBuckets: { spoofed: 'bucket' },
        futureTopLevelUiPref: { version: 3 }
      },
      '"__proto__":{"polluted":true},"constructor":{"bad":true}'
    )

    const first = loadAuthority()
    expect(first.rt.load.needsSave).toBe(true)
    const ui1 = first.loaded.ui
    expect(ui1.sidebarWidth).toBe(280)
    expect(ui1.sidebarOpen).toBe(false)
    expect(ui1.uiZoomLevel).toBe(0)
    expect(ui1.browserDefaultSearchEngine).toBeUndefined()
    expect(ui1.windowBounds).toBeUndefined()
    expect(ui1.usageMachine).toBeUndefined()
    expect(ui1.groupBy).toBe('none')
    expect(ui1.sortBy).toBe('recent')
    expect(ui1.rightSidebarTab).toBe('search')
    expect(ui1.rightSidebarExplorerView).toBe('search')
    expect(ui1.showDotfilesByWorktree).toEqual({ wt1: true })
    expect(ui1.gitGraphFiltersByWorktree).toEqual({ wt1: 'all' })
    expect(Object.hasOwn(ui1.gitGraphFiltersByWorktree!, 'constructor')).toBe(false)
    expect(ui1.statusBarItems).toEqual(['claude', 'resource-usage'])
    expect(ui1.acknowledgedAgentsByPaneKey).toEqual({ 'pane-good': 5000 })
    expect(ui1.pendingRuntimeRepoRemovals).toEqual([
      { environmentId: 'env-1', repoId: 'r-1', requestedAt: 1000 }
    ])
    expect(ui1.trustedOrcaHooks).toEqual({
      'repo-ok': {
        setup: { contentHash: 'h1', approvedAt: 1000 },
        futureHookKind: { contentHash: 'h2', approvedAt: 2000 }
      }
    })
    expect(ui1.customPets).toEqual([{ ...VALID_PET, futurePetMeta: { v: 2 } }])
    expect(Object.hasOwn(ui1, 'groupByHost')).toBe(false)
    expect(Object.hasOwn(ui1, 'featureInteractionTelemetryBuckets')).toBe(false)
    expect(Object.hasOwn(ui1, '__proto__')).toBe(false)
    expect(Object.hasOwn(ui1, 'constructor')).toBe(false)
    expect(Reflect.get(ui1, 'futureTopLevelUiPref')).toEqual({ version: 3 })
    expect(Reflect.get(ui1.botSidebarView!, 'futureSidebarViewKey')).toBe(true)

    // Save repaired state through real Store, close, and reopen: needsSave must be false!
    const store = createStore()
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const second = loadAuthority()
    expect(second.rt.load.needsSave).toBe(false)
    expect(Reflect.get(second.loaded.ui, 'futureTopLevelUiPref')).toEqual({ version: 3 })
    expect(Reflect.get(second.loaded.ui.botSidebarView!, 'futureSidebarViewKey')).toBe(true)
    expect(Reflect.get(second.loaded.ui.customPets![0], 'futurePetMeta')).toEqual({ v: 2 })

    // Recovered profile accepts subsequent valid writes cleanly.
    const recovered = createStore()
    await applyMainWindowUIUpdate(recovered, { sidebarWidth: 360, petOutsideWindow: true })
    await recovered.flushPendingOrThrowAsync()
    await closeTestStores()
    expect(createStore().getUI().sidebarWidth).toBe(360)
  })
})
