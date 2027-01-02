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
  openWindows: unknown[]
} = {
  senderWindow: null,
  wslHeld: false,
  rebuildAppMenuCalls: 0,
  openWindows: []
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
    handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      ipcHandlers.set(ch, fn),
    removeHandler: (ch: string) => ipcHandlers.delete(ch),
    on: vi.fn(),
    removeAllListeners: vi.fn()
  }
}))
vi.mock('../window/app-window-registry', () => ({
  windowOfSender: () => mockState.senderWindow,
  fullAppWindows: () => mockState.openWindows,
  senderIs: () => false
}))
vi.mock('../window/app-window-routing', () => ({
  resolveSenderWindow: () => null,
  sendToMainWindow: vi.fn(),
  sendToSenderWindow: vi.fn()
}))
vi.mock('../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: () => void (mockState.rebuildAppMenuCalls += 1)
}))
vi.mock('../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold', () => ({
  isWslMoveWindowWriteHeld: () => mockState.wslHeld
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

let root = ''
const fakeEvent = { sender: { id: 7 } }
const VALID_PET: Record<string, unknown> = JSON.parse(
  '{"id":"pet-1","label":"Pixel Cat","fileName":"pet-1.png","mimeType":"image/png","kind":"bundle","spriteFps":8,"sprite":{"frameWidth":32,"frameHeight":32,"columns":4,"rows":2,"sheetWidth":128,"sheetHeight":64,"fps":8,"defaultAnimation":"idle","animations":{"idle":{"row":0,"frames":4,"frameDurationsMs":[120,120,120,120]}}}}'
)

const createWindowUiStore = (): SecondaryWindowUIStore & {
  records: Map<string, Record<string, unknown>>
} => {
  const records = new Map<string, Record<string, unknown>>()
  const set = (k: string, v: Record<string, unknown>) => (records.set(k, v), v)
  return {
    records,
    get: (k) => records.get(k),
    seed: (k, base) => set(k, { ...base }),
    update: (k, patch) => set(k, { ...records.get(k), ...patch })
  }
}

async function withBackendBridge(
  getUI: () => PersistedUIState,
  run: (
    forwarded: unknown[],
    windowUIStore: ReturnType<typeof createWindowUiStore>
  ) => Promise<void>
): Promise<void> {
  const forwarded: unknown[] = []
  const windowUIStore = createWindowUiStore()
  const cleanup = registerBackendUiChromeBridge({
    coreIpcForwarder: {
      invoke: async (ch, _ev, args) => (
        forwarded.push([ch, args]),
        ch === 'ui:get' ? getUI() : undefined
      )
    },
    nativeSettings: createDetachedNativeSettingsProjection(testState.dir),
    windowUIStore
  })
  try {
    await run(forwarded, windowUIStore)
  } finally {
    cleanup()
  }
}

function loadAuthority() {
  const rt = new StoreRuntimeState({ dataFile: dataFile() })
  const parser = new LoadedStateParsingOperations(rt, new LoadedCohortMigrationOperations(rt))
  return { rt, loaded: parser.loadFromAuthority(readPersistedStateJson()) }
}

function seedProfileUi(uiPatch: Record<string, unknown>, rawUiExtraJson = ''): void {
  const d = getDefaultPersistedState(testState.dir)
  const uiJson = JSON.stringify({
    ...d.ui,
    ...ONE_SHOT_MIGRATION_MARKERS.ui,
    ...DEFAULT_ON_STATUS_BAR_FLAGS,
    ...uiPatch
  })
  const patched = rawUiExtraJson ? `${uiJson.slice(0, -1)},${rawUiExtraJson}}` : uiJson
  writePersistedStateJson(
    dataFile(),
    JSON.stringify({
      ...d,
      settings: { ...d.settings, ...ONE_SHOT_MIGRATION_MARKERS.settings },
      ui: '__UI__'
    }).replace('"__UI__"', patched)
  )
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
    mockState.openWindows = []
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
      ...['corrupt-width', 0, -10, Number.NaN, undefined].map((v) => ({ sidebarWidth: v })),
      ...[undefined, 'botTemplates', 'bogus-view'].map((v) => ({ activeView: v })),
      { uiZoomLevel: Number.POSITIVE_INFINITY },
      ...[
        'not-bounds',
        { x: 0, y: 0, width: 0, height: 600 },
        { x: 0, y: 0, width: 800, height: -5 },
        { x: Number.NaN, y: 0, width: 800, height: 600 }
      ].map((v) => ({ windowBounds: v })),
      { collapsedGroups: sparse },
      { hiddenWslMovedProjectKeys: sparse },
      { botItemActivityMarks: { 'h\0b\0u': { seen: Number.NaN } } },
      { trustedOrcaHooks: JSON.parse('{"constructor":{"all":{"approvedAt":1}}}') },
      { customPets: [{ ...VALID_PET, injectedExtra: true }] },
      ...Object.entries(
        Object(
          JSON.parse(
            '{"uiZoomLevel":"huge","usageMachine":"ssh:box-1","browserDefaultSearchEngine":"bogus-engine","workspaceBoardOpacity":1.5,"sidebarBotsHeight":0,"sidebarThreadsPosition":3,"groupBy":"flat","sortBy":"bogus","statusBarItems":["bogus-item"],"worktreeCardProperties":["bogus-prop"],"workspaceHostScope":"bogus-host","acknowledgedAgentsByPaneKey":{"pane1":-1},"trustedOrcaHooks":{"r1":{"setup":{"contentHash":123,"approvedAt":1}}},"pendingRuntimeRepoRemovals":[{"environmentId":"","repoId":"r1","requestedAt":1}],"customPets":[{"id":"","label":"Bad"}],"featureTipsSeenIds":["bogus-tip"],"featureInteractions":{"bogusInteraction":{"firstInteractedAt":1000}},"__unknownUiKey__":"SECRET_VALUE_MUST_NOT_LEAK","onboardingSettled":true,"starNagCompleted":true,"dashboardPopoutBounds":{"x":0,"y":0,"width":400,"height":400},"threadRecords":{},"featureInteractionTelemetryBuckets":{"bad":true}}'
          )
        )
      ).map(([k, v]) => ({ [k]: v })),
      { usageMachine: 'bogus' },
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true}}'),
      { activeView: 'settings', sidebarWidth: 'corrupt-width' },
      { browserKagiSessionLink: null, sidebarWidth: -5 },
      {
        trustedOrcaHooks: { r1: { setup: { contentHash: 'abc', approvedAt: 1000 } } },
        uiZoomLevel: Number.NaN
      }
    ]
    for (const payload of invalidPayloads) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: testing malformed untyped IPC payloads.
      const err = await applyMainWindowUIUpdate(store, payload as Partial<PersistedUIState>).catch(
        (e: unknown) => e
      )
      expect(err).toBeInstanceOf(Error)
      expect(String(err)).not.toContain('SECRET_VALUE_MUST_NOT_LEAK')
    }
    expect(store.getUI()).toEqual(base)
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const reopened = createStore().getUI()
    expect(reopened).toMatchObject({
      sidebarWidth: 310,
      uiZoomLevel: 0.5,
      activeView: 'terminal',
      browserKagiSessionLink: 'https://kagi.com/search?token=keep-secret-token',
      trustedOrcaHooks: {}
    })
    expect(Object.hasOwn(reopened, '__unknownUiKey__')).toBe(false)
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
    expect([
      windowUIStore.records.size,
      mockState.rebuildAppMenuCalls,
      store.getUI().petVisible
    ]).toEqual([0, 0, undefined])

    await mainHandler(fakeEvent, { uiZoomLevel: -1, statusBarVisible: false, petVisible: false })
    expect([
      windowUIStore.records.get('win-2')?.uiZoomLevel,
      windowUIStore.records.get('win-2')?.statusBarVisible,
      mockState.rebuildAppMenuCalls,
      store.getUI().uiZoomLevel,
      store.getUI().petVisible
    ]).toEqual([-1, false, 1, 0, false])

    await withBackendBridge(
      () => store.getUI(),
      async (forwarded, bridgeWindowStore) => {
        const bridgeHandler = ipcHandlers.get('ui:set')!
        await expect(
          bridgeHandler(fakeEvent, { uiZoomLevel: 1, usageMachine: 'ssh:nope' })
        ).rejects.toThrow('Invalid UI state update')
        expect([bridgeWindowStore.records.size, forwarded]).toEqual([0, []])
        await bridgeHandler(fakeEvent, { uiZoomLevel: 1.5, wslMovedSectionCollapsed: true })
        expect(bridgeWindowStore.records.get('win-2')?.uiZoomLevel).toBe(1.5)
        expect(forwarded).toContainEqual(['ui:set', [{ wslMovedSectionCollapsed: true }]])
      }
    )
  })

  it('never resends shared UI to other windows for a plugin page change, now or on a later per-window write', async () => {
    const send = vi.fn()
    mockState.openWindows = [
      {
        windowKey: 'win-2',
        kind: 'workspace',
        window: { isDestroyed: () => false, webContents: { send } }
      }
    ]
    registerUIHandlers(createStore(), { windowUIStore: createWindowUiStore() })
    const setUI = ipcHandlers.get('ui:set')!
    const pageId = 'page:plugin:sample.inbox/main'

    await setUI(fakeEvent, { activityBarHidden: [pageId] })
    await setUI(fakeEvent, { sidebarWidth: 333 })
    expect(send).not.toHaveBeenCalled()

    await setUI(fakeEvent, { activityBarHidden: [pageId, 'plugin:sample.inbox/side'] })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps saved plugin page ids when another window writes lists from before the page change', async () => {
    const store = createStore()
    registerUIHandlers(store, { windowUIStore: createWindowUiStore() })
    const setUI = ipcHandlers.get('ui:set')!
    const [inbox, board] = ['page:plugin:sample.inbox/main', 'page:plugin:sample.board/main']
    await setUI(fakeEvent, { activityBarOrder: [board, inbox], activityBarHidden: [inbox] })

    // The main window is closed, so nothing repairs the lists after this write.
    mockState.senderWindow = { windowKey: 'win-2', kind: 'workspace', webContentsId: 99 }
    await setUI(fakeEvent, {
      activityBarOrder: ['search', 'explorer', inbox],
      activityBarHidden: ['search']
    })
    const kept = {
      activityBarOrder: ['search', 'explorer', board, inbox],
      activityBarHidden: ['search', inbox]
    }
    expect(store.getRawUI()).toMatchObject(kept)

    // The backend answers every window through this one handler.
    await applyMainWindowUIUpdate(store, { activityBarHidden: ['ports'] }, true)
    expect(store.getRawUI()).toMatchObject({ ...kept, activityBarHidden: ['ports', inbox] })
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
      ],
      workspaceStatuses: [
        { id: 'custom-1', label: 'Blocked', color: 'rose', icon: 'flag', futureStatus: 'blue' }
      ],
      statusBarUsageFormat: {
        template: '{pct}%',
        byProvider: { claude: '{pct}', futureProvider: '{x}' }
      }
    })
    const store = createStore()
    const echoedFormat = JSON.parse(
      '{"template":"{pct}%","byProvider":{"claude":"{pct}","futureProvider":"{x}"}}'
    )
    // Echo of stored opaque futureProvider survives durable writes and repeat echoes.
    await applyMainWindowUIUpdate(store, {
      statusBarUsageFormat: echoedFormat,
      workspaceStatuses: JSON.parse(
        '[{"id":"custom-1","label":"Blocked!","color":"rose","icon":"flag","futureStatus":"blue"}]'
      )
    })
    await applyMainWindowUIUpdate(store, { statusBarUsageFormat: echoedFormat })
    await applyMainWindowUIUpdate(store, {})
    await applyMainWindowUIUpdate(
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying retired key tolerance.
      { groupByHost: true, sidebarWidth: 340 } as Partial<PersistedUIState>
    )
    const botFolders = {
      folders: [
        { id: 'f1', name: 'Work', folded: true, keys: ['bot-1'], color: '#ff0000' },
        {
          id: 'f2',
          name: 'Home',
          folded: false,
          keys: [],
          icon: { type: 'emoji' as const, emoji: '🏠' }
        }
      ]
    }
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
      botSidebarFolders: botFolders,
      hiddenWslMovedProjectKeys: ['wsl:ubuntu:/repo'],
      rightSidebarTab: 'plugin:acme.demo/panel',
      taskResumeState: {
        ...store.getUI().taskResumeState,
        linearMode: 'views',
        linearContext: undefined
      },
      botSidebarView: {
        ...store.getUI().botSidebarView!,
        hidePausedBots: true,
        rowStyle: 'minimal'
      },
      customPets: store.getUI().customPets,
      trustedOrcaHooks: store.getUI().trustedOrcaHooks,
      pendingRuntimeRepoRemovals: store.getUI().pendingRuntimeRepoRemovals
    })
    await applyMainWindowUIUpdate(store, { usageMachine: null })
    expect(store.getUI().botSidebarView).toMatchObject({
      hidePausedBots: true,
      rowStyle: 'minimal'
    })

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

    const reopenedStore = createStore()
    const ui = reopenedStore.getUI()
    expect(ui).toMatchObject({
      sidebarWidth: 340,
      uiZoomLevel: -1.5,
      windowBounds: { x: -1920, y: -120, width: 1440, height: 900 },
      usageMachine: null,
      wslMovedSectionCollapsed: true,
      // Paired phones read the folders from here.
      botSidebarFolders: botFolders,
      hiddenWslMovedProjectKeys: ['wsl:ubuntu:/repo'],
      rightSidebarTab: 'plugin:acme.demo/panel'
    })
    expect([
      Object.hasOwn(ui, 'groupByHost'),
      Reflect.get(ui.botSidebarView!, 'futureViewOption'),
      Reflect.get(ui.taskResumeState!, 'futureResumeField'),
      Reflect.get(ui.customPets![0], 'futurePetField'),
      Reflect.get(ui.workspaceStatuses![0], 'futureStatus'),
      Reflect.get(reopenedStore.getRawUI().statusBarUsageFormat!.byProvider!, 'futureProvider'),
      Reflect.get(ui.statusBarUsageFormat!.byProvider!, 'futureProvider')
    ]).toEqual([false, { mode: 'grid' }, 'sprint-1', { hat: 'wizard' }, 'blue', '{x}', '{x}'])
    await applyMainWindowUIUpdate(reopenedStore, { statusBarUsageFormat: echoedFormat })
    await withBackendBridge(
      () => reopenedStore.getUI(),
      async (forwarded) => {
        mockState.senderWindow = { windowKey: 'win-2', kind: 'workspace', webContentsId: 99 }
        await ipcHandlers.get('ui:get')!(fakeEvent)
        await ipcHandlers.get('ui:set')!(fakeEvent, { statusBarUsageFormat: echoedFormat })
        expect(forwarded).toContainEqual(['ui:set', [{ statusBarUsageFormat: echoedFormat }]])
      }
    )
  })

  it('repairs corrupt loaded UI fields while salvaging valid siblings, legacy migrations, and future keys with needsSave=false on reopen', async () => {
    const hex = 'a'.repeat(64)
    const identOk = {
      until: 1000,
      revision: 3,
      sentAt: 500,
      agent: 'claude',
      promptId: hex,
      promptInteractionId: hex
    }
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
        botSidebarView: JSON.parse(
          '{"sortBy":"recent","hidePausedBots":true,"hideSleepingWorkers":false,"workerDisplay":{"projectBadge":true,"projectName":"bad","agentIcon":false,"timestamp":true,"status":false},"futureSidebarViewKey":true}'
        ),
        statusBarUsageFormat: {
          template: '{pct}%',
          byProvider: { claude: '{pct}', codex: 123, futureProvider: '{x}' }
        },
        taskResumeState: {
          githubMode: 'project',
          githubProjectHiddenFieldIdsByView: { v1: ['f1', 999], v2: ['f2'], v3: 'bad' }
        },
        threadRecords: {
          t1: {
            workspace: 'w1',
            agent: 'claude',
            pane: 'p1',
            last: { title: 'hi', at: 1000, midTurn: false }
          }
        },
        threadNotificationSnoozes: {
          bare: { until: 1000, revision: 1 },
          badCleared: { until: 1000, revision: 5, cleared: false, sentAt: 500, agent: 'claude' },
          badPromptId: { until: 1000, revision: 6, sentAt: 500, agent: 'claude', promptId: 'bad' },
          badInteractionId: {
            until: 1000,
            revision: 7,
            sentAt: 500,
            agent: 'claude',
            promptInteractionId: hex.toUpperCase()
          },
          clearedOk: { until: 1000, revision: 2, cleared: true },
          identOk,
          numOk: 4
        },
        workspaceStatuses: [
          { id: 'custom-1', label: 'Blocked', color: 'rose', icon: 'flag', futureStatus: 'blue' }
        ],
        groupByHost: true,
        featureInteractionTelemetryBuckets: { spoofed: 'bucket' },
        futureTopLevelUiPref: JSON.parse('{"constructor":42,"ok":1}')
      },
      '"__proto__":{"polluted":true},"constructor":{"bad":true}'
    )

    const first = loadAuthority()
    expect(first.rt.load.needsSave).toBe(true)
    const ui1 = first.loaded.ui
    expect(ui1).toMatchObject({
      sidebarWidth: 280,
      sidebarOpen: false,
      uiZoomLevel: 0,
      groupBy: 'none',
      sortBy: 'recent',
      rightSidebarTab: 'search',
      rightSidebarExplorerView: 'search',
      showDotfilesByWorktree: { wt1: true },
      gitGraphFiltersByWorktree: { wt1: 'all' },
      statusBarItems: ['claude', 'resource-usage'],
      acknowledgedAgentsByPaneKey: { 'pane-good': 5000 },
      pendingRuntimeRepoRemovals: [{ environmentId: 'env-1', repoId: 'r-1', requestedAt: 1000 }],
      trustedOrcaHooks: {
        'repo-ok': {
          setup: { contentHash: 'h1', approvedAt: 1000 },
          futureHookKind: { contentHash: 'h2', approvedAt: 2000 }
        }
      },
      customPets: [{ ...VALID_PET, futurePetMeta: { v: 2 } }],
      statusBarUsageFormat: {
        template: '{pct}%',
        byProvider: { claude: '{pct}', futureProvider: '{x}' }
      },
      threadRecords: {
        t1: { workspace: 'w1', agent: 'claude', pane: 'p1', last: { title: 'hi', at: 1000 } }
      }
    })
    expect(ui1.threadNotificationSnoozes).toEqual({
      clearedOk: { until: 1000, revision: 2, cleared: true },
      identOk,
      numOk: 4
    })
    const futureTop = Reflect.get(ui1, 'futureTopLevelUiPref')
    expect([
      ui1.browserDefaultSearchEngine,
      ui1.windowBounds,
      ui1.usageMachine,
      ['groupByHost', 'featureInteractionTelemetryBuckets', '__proto__', 'constructor'].some((k) =>
        Object.hasOwn(ui1, k)
      ),
      Object.hasOwn(ui1.gitGraphFiltersByWorktree!, 'constructor'),
      futureTop,
      Object.hasOwn(Object(futureTop), 'constructor'),
      Reflect.get(ui1.botSidebarView!, 'futureSidebarViewKey'),
      Reflect.get(ui1.workspaceStatuses![0], 'futureStatus'),
      ui1.botSidebarView?.workerDisplay,
      ui1.taskResumeState?.githubProjectHiddenFieldIdsByView
    ]).toEqual([
      undefined,
      undefined,
      undefined,
      false,
      false,
      { ok: 1 },
      false,
      true,
      'blue',
      { projectBadge: true, projectName: false, agentIcon: false, timestamp: true, status: false },
      { v1: ['f1'], v2: ['f2'] }
    ])

    // Save repaired state through real Store, close, and reopen: needsSave must be false!
    const store = createStore()
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const second = loadAuthority()
    expect([
      second.rt.load.needsSave,
      Reflect.get(second.loaded.ui, 'futureTopLevelUiPref'),
      Reflect.get(second.loaded.ui.botSidebarView!, 'futureSidebarViewKey'),
      Reflect.get(second.loaded.ui.customPets![0], 'futurePetMeta'),
      Reflect.get(second.loaded.ui.workspaceStatuses![0], 'futureStatus')
    ]).toEqual([false, { ok: 1 }, true, { v: 2 }, 'blue'])

    // Recovered profile accepts subsequent valid writes cleanly.
    const recovered = createStore()
    await applyMainWindowUIUpdate(recovered, { sidebarWidth: 360, petOutsideWindow: true })
    await recovered.flushPendingOrThrowAsync()
    await closeTestStores()
    expect(createStore().getUI().sidebarWidth).toBe(360)

    for (const [label, expected] of [
      [' ', 'Status 1'],
      [`${'a'.repeat(31)} b`, 'a'.repeat(31)]
    ]) {
      await closeTestStores()
      seedProfileUi({ workspaceStatuses: [{ id: 's1', label, color: 'rose', icon: 'flag' }] })
      const repairedStatus = loadAuthority()
      await createStore().flushPendingOrThrowAsync()
      expect([
        repairedStatus.rt.load.needsSave,
        repairedStatus.loaded.ui.workspaceStatuses?.[0]?.label,
        loadAuthority().rt.load.needsSave
      ]).toEqual([true, expected, false])
    }
  })
})
