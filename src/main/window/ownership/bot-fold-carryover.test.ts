import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Display } from 'electron'
import { botChatFoldKey } from '../../../shared/bots/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getDefaultSettings, getDefaultUIState } from '../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { BOTS_GROUP_KEY } from '../../../shared/sidebar-list/sections/group-keys'
import {
  botRowCollapseKey,
  pickBotChatFoldsForClaims
} from '../../../shared/ui-chrome/bot-fold-carryover'
import { snapshotWindowChromeUIState } from '../../../shared/ui-chrome/window-chrome-ui-state'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type BotWindowClaim
} from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../shared/worktree/types'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { Store } from '../../persistence/loading-store/store'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'

type FakeDisplay = Pick<Display, 'id' | 'bounds' | 'workArea' | 'scaleFactor'>
type IpcHandler = (event: { sender: FakeWebContents }, ...args: unknown[]) => unknown

const mocks = vi.hoisted(
  (): {
    displays: FakeDisplay[]
    handlers: Map<string, IpcHandler>
    onListeners: Map<string, ((...args: unknown[]) => void)[]>
  } => ({
    displays: [],
    handlers: new Map<string, IpcHandler>(),
    onListeners: new Map<string, ((...args: unknown[]) => void)[]>()
  })
)

vi.mock('electron', () => ({
  app: { on: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      mocks.handlers.delete(channel)
    },
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const list = mocks.onListeners.get(channel) ?? []
      list.push(listener)
      mocks.onListeners.set(channel, list)
    },
    removeAllListeners: (channel: string) => {
      mocks.onListeners.delete(channel)
    }
  },
  screen: {
    getAllDisplays: () => mocks.displays,
    getDisplayMatching: () => mocks.displays[0]
  }
}))

vi.mock('../../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: vi.fn()
}))

import { registerUIHandlers } from '../../ipc/ui'
import {
  appWindowByKey,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../app-window-registry'
import { AppWindowListCoordinator } from '../window-list/app-window-list-coordinator'
import { carryOverMovedBotFolds, seedMovedBotsFoldState } from './bot-fold-carryover-sync'

const HOST = LOCAL_EXECUTION_HOST_ID
const PRIMARY_DISPLAY: FakeDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 25, width: 1920, height: 1055 },
  scaleFactor: 2
}

const BOT_1: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  botId: 'bot-1',
  homeWorkspaceKey: folderWorkspaceKey('home-1')
}
const BOT_2: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  botId: 'bot-2',
  homeWorkspaceKey: folderWorkspaceKey('home-2')
}
const BOT_3: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  botId: 'bot-3',
  homeWorkspaceKey: folderWorkspaceKey('home-3')
}
const BOT_4: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  botId: 'bot-4',
  homeWorkspaceKey: folderWorkspaceKey('home-4')
}
const ALL_BOTS = [BOT_1, BOT_2, BOT_3, BOT_4] as const

let nextWebContentsId = 1200

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  readonly sent: { channel: string; payload: unknown }[] = []

  isDestroyed = (): boolean => this.destroyed
  send = (channel: string, payload: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeBrowserWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  bounds = { x: 40, y: 40, width: 1200, height: 800 }

  isDestroyed = (): boolean => this.destroyed
  isMaximized = (): boolean => false
  isFullScreen = (): boolean => false
  isMinimized = (): boolean => false
  isVisible = (): boolean => true
  getBounds = () => ({ ...this.bounds })
  getNormalBounds = () => ({ ...this.bounds })
  destroy = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.emit('closed')
  }
}

function asBrowserWindow(win: FakeBrowserWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeBrowserWindow implements the BrowserWindow surface exercised by window-list and ownership tests.
  return win as unknown as BrowserWindow
}

function createFakeStore(initial: Partial<PersistedUIState> = {}): Store {
  const settings = getDefaultSettings('/tmp')
  let ui: PersistedUIState = {
    ...getDefaultUIState(),
    collapsedGroups: [],
    botChatFolds: {},
    ...initial
  }
  const listeners = new Set<(next: PersistedUIState) => void>()
  const snapshotOf = (): PersistedUIState => ({
    ...ui,
    collapsedGroups: [...ui.collapsedGroups],
    ...(ui.botChatFolds ? { botChatFolds: { ...ui.botChatFolds } } : {})
  })
  const fakeStore: Pick<
    Store,
    | 'getSettings'
    | 'getUI'
    | 'getReleaseChannelOverride'
    | 'updateUI'
    | 'onSettingsChanged'
    | 'onUIChanged'
    | 'flushPendingAsync'
    | 'recordFeatureInteraction'
  > = {
    getSettings: () => settings,
    getUI: snapshotOf,
    getReleaseChannelOverride: () => null,
    updateUI: (updates: Partial<PersistedUIState>) => {
      ui = { ...ui, ...updates }
      const snap = snapshotOf()
      for (const listener of listeners) {
        listener(snap)
      }
    },
    onSettingsChanged: () => () => {},
    onUIChanged: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    flushPendingAsync: async () => {},
    recordFeatureInteraction: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the Store surface used by NativeSettingsProjection and ui IPC.
  return fakeStore as unknown as Store
}

function openRegisteredWindow(kind: AppWindowKind, windowKey: string): FakeBrowserWindow {
  const win = new FakeBrowserWindow()
  registerAppWindow(asBrowserWindow(win), {
    kind,
    restore: 'window-list',
    windowKey
  })
  return win
}

function invokeGetUI(win: FakeBrowserWindow): PersistedUIState {
  const handler = mocks.handlers.get('ui:get')
  if (!handler) {
    throw new Error('Missing handler for ui:get')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ui:get returns PersistedUIState.
  return handler({ sender: win.webContents }) as PersistedUIState
}

function invokeSetUI(win: FakeBrowserWindow, payload: Partial<PersistedUIState>): void {
  const handler = mocks.handlers.get('ui:set')
  if (!handler) {
    throw new Error('Missing handler for ui:set')
  }
  handler({ sender: win.webContents }, payload)
}

async function createHarness(initialUI: Partial<PersistedUIState>) {
  const profileDir = mkdtempSync(join(tmpdir(), 'orca-bot-fold-carry-'))
  const store = createFakeStore(initialUI)
  const nativeSettings = createStoreNativeSettingsProjection(store)
  const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
  await coordinator.initialize(profileDir)
  registerUIHandlers(store, { windowUIStore: coordinator.ui })

  const windowsByKey = new Map<string, FakeBrowserWindow>()
  const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
  windowsByKey.set(MAIN_WINDOW_KEY, mainWin)

  const service = new WindowOwnershipService({
    windows: {
      isLive: (windowKey) => {
        const win = windowsByKey.get(windowKey)
        return Boolean(win && !win.isDestroyed())
      },
      isReady: (windowKey) => {
        const win = windowsByKey.get(windowKey)
        return Boolean(win && !win.isDestroyed())
      },
      openWindow: (request) => {
        const claims = request.claims ?? [request.primaryClaim]
        const baseUI = seedMovedBotsFoldState({
          baseUI: snapshotWindowChromeUIState(nativeSettings.getUI()),
          claims,
          resolveBotSourceWindowKey: (claim) =>
            service.ownerOf(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)),
          nativeSettings,
          windowUIStore: coordinator.ui
        })
        coordinator.ui.seed(request.windowKey, baseUI)
        const win = openRegisteredWindow(request.kind, request.windowKey)
        windowsByKey.set(request.windowKey, win)
        return true
      },
      waitUntilReady: async () => true,
      destroyWindow: (windowKey) => {
        windowsByKey.get(windowKey)?.destroy()
      },
      closeWindow: (windowKey) => {
        windowsByKey.get(windowKey)?.destroy()
      },
      focusWindow: () => true,
      requestRelease: async (_windowKey, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: (snapshot) => {
        for (const win of windowsByKey.values()) {
          if (!win.isDestroyed()) {
            win.webContents.send('ownership:changed', snapshot)
          }
        }
      },
      sendMoved: () => {},
      sendMoveFailed: () => {},
      onBotMovesCommitted: (moves) => {
        carryOverMovedBotFolds({
          moves,
          nativeSettings,
          windowUIStore: coordinator.ui,
          notifySecondaryWindow: (windowKey, ui) => {
            const entry = appWindowByKey(windowKey)
            if (entry && !entry.window.isDestroyed()) {
              entry.window.webContents.send('ui:stateChanged', ui)
            }
          }
        })
      },
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...windowsByKey.keys()]
    },
    persistence: {
      setWindowPayload: (windowKey, payload, options) => {
        coordinator.setWindowPayload(windowKey, payload, options)
      },
      clearWindowPayload: (windowKey) => {
        coordinator.setWindowPayload(windowKey, undefined)
      }
    },
    catalog: {
      getMembershipInput: () => ({
        rows: ALL_BOTS.map((bot): Worktree => ({
          id: bot.homeWorkspaceKey,
          hostId: bot.hostId,
          repoId: '__folder__',
          path: `/tmp/${bot.botId}`,
          head: 'abc123',
          branch: 'main',
          isBare: false,
          isMainWorktree: false,
          displayName: bot.botId,
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }))
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set(
          ALL_BOTS.map((bot) => workspaceIdentityOf(bot.hostId, bot.homeWorkspaceKey))
        )
      }),
      hasProject: () => false,
      hasBot: (hostId, homeWorkspaceKey, botId) =>
        ALL_BOTS.some(
          (bot) =>
            bot.hostId === hostId &&
            bot.homeWorkspaceKey === homeWorkspaceKey &&
            bot.botId === botId
        ),
      isBotHome: (hostId, workspaceKey) =>
        ALL_BOTS.some((bot) => bot.hostId === hostId && bot.homeWorkspaceKey === workspaceKey),
      findWorkspaceRow: (hostId, workspaceKey) => ({
        exists: ALL_BOTS.some(
          (bot) => bot.hostId === hostId && bot.homeWorkspaceKey === workspaceKey
        ),
        isArchived: false,
        isFolder: true
      }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })

  return {
    profileDir,
    store,
    coordinator,
    service,
    mainWin,
    windowsByKey,
    cleanup: () => {
      coordinator.dispose()
      resetAppWindowRegistryForTests()
      rmSync(profileDir, { recursive: true, force: true })
    }
  }
}

describe('bot sidebar fold carry-over across window moves, move-back, and close', () => {
  let cleanups: (() => void)[] = []

  beforeEach(() => {
    mocks.displays = [PRIMARY_DISPLAY]
    mocks.handlers.clear()
    mocks.onListeners.clear()
    resetAppWindowRegistryForTests()
    cleanups = []
  })

  afterEach(() => {
    for (const fn of cleanups.toReversed()) {
      fn()
    }
  })

  it('carries moved bots row and chat folds to a new window without copying section collapses or unrelated bots, stays isolated, and carries changes back on release and window close', async () => {
    const bot1HomeChat = botChatFoldKey(HOST, BOT_1.botId, 'chat-home')
    const bot2HomeChat = botChatFoldKey(HOST, BOT_2.botId, 'chat-home')
    const bot2SideChat = botChatFoldKey(HOST, BOT_2.botId, 'chat-side')
    const bot3HomeChat = botChatFoldKey(HOST, BOT_3.botId, 'chat-home')
    const bot4HomeChat = botChatFoldKey(HOST, BOT_4.botId, 'chat-home')

    const h = await createHarness({
      collapsedGroups: [
        BOTS_GROUP_KEY,
        botRowCollapseKey(BOT_1),
        botRowCollapseKey(BOT_3),
        botRowCollapseKey(BOT_4)
      ],
      botChatFolds: {
        [bot1HomeChat]: 'open',
        [bot2HomeChat]: 'open',
        [bot2SideChat]: 'folded',
        [bot4HomeChat]: 'open'
      }
    })
    cleanups.push(h.cleanup)

    // 1. Move bots 1, 2, 3 from Main into a new bot window.
    const moveRes = await h.service.claimBatch([BOT_1, BOT_2, BOT_3], 'new-window', {
      cause: 'user'
    })
    expect(moveRes.ok).toBe(true)
    if (!moveRes.ok) {
      return
    }
    const secondaryKey = moveRes.windowKey
    const secondaryWin = h.windowsByKey.get(secondaryKey)!

    // Secondary window inherits each moved bot's row collapse & chat folds, while starting the Bots section unfolded
    // and excluding unrelated bot-4.
    const secondaryUI = invokeGetUI(secondaryWin)
    expect(secondaryUI.collapsedGroups).toEqual([
      botRowCollapseKey(BOT_1),
      botRowCollapseKey(BOT_3)
    ])
    expect(secondaryUI.botChatFolds).toEqual({
      [bot1HomeChat]: 'open',
      [bot2HomeChat]: 'open',
      [bot2SideChat]: 'folded'
    })

    // 2. Toggling in the secondary window must not flip Main or broadcast to Main.
    h.mainWin.webContents.sent.length = 0
    secondaryWin.webContents.sent.length = 0

    invokeSetUI(secondaryWin, {
      // Unfold bot-1, fold bot-2, keep bot-3 folded.
      collapsedGroups: [botRowCollapseKey(BOT_2), botRowCollapseKey(BOT_3)],
      botChatFolds: {
        [bot1HomeChat]: 'folded',
        [bot2HomeChat]: 'open',
        [bot2SideChat]: 'open',
        [bot3HomeChat]: 'open'
      }
    })

    expect(h.mainWin.webContents.sent).toEqual([])
    expect(invokeGetUI(h.mainWin).collapsedGroups).toEqual([
      BOTS_GROUP_KEY,
      botRowCollapseKey(BOT_1),
      botRowCollapseKey(BOT_3),
      botRowCollapseKey(BOT_4)
    ])
    expect(invokeGetUI(h.mainWin).botChatFolds).toEqual({
      [bot1HomeChat]: 'open',
      [bot2HomeChat]: 'open',
      [bot2SideChat]: 'folded',
      [bot4HomeChat]: 'open'
    })

    // 3. Move bot-1 back to Main via explicit release: bot-1 stays unfolded and its Home Chat stays folded in Main,
    // without touching bot-4 or Main's Bots section collapse.
    h.mainWin.webContents.sent.length = 0
    await h.service.release(secondaryKey, BOT_1)

    const mainAfterBot1 = invokeGetUI(h.mainWin)
    expect(mainAfterBot1.collapsedGroups).toEqual([
      BOTS_GROUP_KEY,
      botRowCollapseKey(BOT_3),
      botRowCollapseKey(BOT_4)
    ])
    expect(mainAfterBot1.botChatFolds).toEqual({
      [bot2HomeChat]: 'open',
      [bot2SideChat]: 'folded',
      [bot4HomeChat]: 'open',
      [bot1HomeChat]: 'folded'
    })
    // ui:stateChanged is delivered to Main before ownership:changed so the returning bot never flashes stale state.
    const mainChannels = h.mainWin.webContents.sent.map((entry) => entry.channel)
    expect(mainChannels.indexOf('ui:stateChanged')).toBeGreaterThanOrEqual(0)
    expect(mainChannels.indexOf('ui:stateChanged')).toBeLessThan(
      mainChannels.indexOf('ownership:changed')
    )

    // 4. Closing the secondary window carries bot-2 and bot-3's updated states back to Main before window destruction.
    await h.service.handleWindowClosing(secondaryKey, null)
    secondaryWin.destroy()

    const mainAfterClose = invokeGetUI(h.mainWin)
    expect(mainAfterClose.collapsedGroups).toEqual([
      BOTS_GROUP_KEY,
      botRowCollapseKey(BOT_3),
      botRowCollapseKey(BOT_4),
      botRowCollapseKey(BOT_2)
    ])
    expect(mainAfterClose.botChatFolds).toEqual({
      [bot4HomeChat]: 'open',
      [bot1HomeChat]: 'folded',
      [bot2HomeChat]: 'open',
      [bot2SideChat]: 'open',
      [bot3HomeChat]: 'open'
    })
  })

  it('carries bot fold state into an already-open secondary window before ownership:changed', async () => {
    const bot1HomeChat = botChatFoldKey(HOST, BOT_1.botId, 'chat-home')
    const bot2HomeChat = botChatFoldKey(HOST, BOT_2.botId, 'chat-home')

    const h = await createHarness({
      collapsedGroups: [botRowCollapseKey(BOT_2)],
      botChatFolds: {
        [bot1HomeChat]: 'open',
        [bot2HomeChat]: 'open'
      }
    })
    cleanups.push(h.cleanup)

    // Open a secondary window with bot-1 first.
    const first = await h.service.claim(BOT_1, 'new-window', { cause: 'user' })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    const winKey = first.windowKey
    const secondaryWin = h.windowsByKey.get(winKey)!
    expect(invokeGetUI(secondaryWin).collapsedGroups).toEqual([])
    expect(invokeGetUI(secondaryWin).botChatFolds).toEqual({ [bot1HomeChat]: 'open' })

    // Now move collapsed bot-2 into the already-open secondary window.
    secondaryWin.webContents.sent.length = 0
    const second = await h.service.claim(BOT_2, { windowKey: winKey }, { cause: 'user' })
    expect(second.ok).toBe(true)

    expect(invokeGetUI(secondaryWin).collapsedGroups).toEqual([botRowCollapseKey(BOT_2)])
    expect(invokeGetUI(secondaryWin).botChatFolds).toEqual({
      [bot1HomeChat]: 'open',
      [bot2HomeChat]: 'open'
    })
    const channels = secondaryWin.webContents.sent.map((entry) => entry.channel)
    expect(channels.indexOf('ui:stateChanged')).toBeGreaterThanOrEqual(0)
    expect(channels.indexOf('ui:stateChanged')).toBeLessThan(channels.indexOf('ownership:changed'))
  })

  it('picks only claimed bots chat folds when upgrading a legacy restore record', () => {
    const bot1Home = botChatFoldKey(HOST, BOT_1.botId, 'chat-home')
    const bot2Home = botChatFoldKey(HOST, BOT_2.botId, 'chat-home')
    const picked = pickBotChatFoldsForClaims(
      {
        [bot1Home]: 'open',
        [bot2Home]: 'open'
      },
      [BOT_1]
    )
    expect(picked).toEqual({ [bot1Home]: 'open' })
  })
})
