import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'

const electron = vi.hoisted(
  (): {
    focused: unknown
    fromWebContents: ReturnType<typeof vi.fn<(contents: unknown) => unknown>>
    showOpenDialog: ReturnType<
      typeof vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>>
    >
    ipcHandlers: Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>
  } => ({
    focused: null,
    fromWebContents: vi.fn((_contents: unknown) => null),
    showOpenDialog: vi.fn(async (..._args: unknown[]) => ({
      canceled: true,
      filePaths: []
    })),
    ipcHandlers: new Map()
  })
)

vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: () => electron.focused,
    fromWebContents: (contents: unknown) => electron.fromWebContents(contents)
  },
  dialog: {
    showOpenDialog: electron.showOpenDialog
  },
  ipcMain: {
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    ) => electron.ipcHandlers.set(channel, listener),
    removeHandler: (channel: string) => electron.ipcHandlers.delete(channel)
  }
}))

import {
  isFullTrustWindowSender,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from './app-window-registry'
import {
  resolveSenderWindow,
  routeMenuZoomToFocusedWindow,
  sendToAllFullWindows,
  sendToAllFullWindowsOrFallback,
  sendToFocusedFullWindow,
  sendToMainWindow,
  sendToOtherFullWindows,
  sendToSenderWindow
} from './app-window-routing'
import {
  handleMainWindowSkillIpc,
  withSkillIpcRegistrar
} from '../ipc/skills/skill-ipc-main-window'
import { registerRepoFolderPickerHandlers } from '../ipc/repos/repo-folder-picker-handlers'
import { emitCloneProgressFromText } from '../ipc/repos/repo-clone-progress'
import { registerDashboardPopoutHandlers } from '../ipc/dashboard/dashboard-popout'
import { broadcastGitHubWorkItemMutation } from '../ipc/source-control/github-work-item-mutation-events'
import { registerAppReloadHandler } from './app-reload-ipc'
import type { Store } from '../persistence/loading-store/store'

let nextWebContentsId = 100

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  zoomLevel = 0
  readonly sent: [string, ...unknown[]][] = []
  isDestroyed = (): boolean => this.destroyed
  getZoomLevel = (): number => this.zoomLevel
  setZoomLevel = (level: number): void => {
    this.zoomLevel = level
  }
  send = (channel: string, ...args: unknown[]): void => {
    this.sent.push([channel, ...args])
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  focus(): void {
    this.focused = true
    electron.focused = this
    this.emit('focus')
  }
  close(): void {
    this.destroyed = true
    this.focused = false
    if (electron.focused === this) {
      electron.focused = null
    }
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function open(kind: AppWindowKind, windowKey?: string): FakeWindow {
  const window = new FakeWindow()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the FakeWindow surface used by the registry
  registerAppWindow(window as unknown as BrowserWindow, { kind, restore: 'none', windowKey })
  return window
}

function invokeEvent(contents: FakeWebContents): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC handlers read only event.sender
  return { sender: contents as unknown as WebContents } as IpcMainInvokeEvent
}

describe('app window IPC routing', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    electron.focused = null
    electron.fromWebContents.mockReset()
    electron.showOpenDialog.mockClear()
    electron.ipcHandlers.clear()
  })

  it('cancels overlapping folder picks until the first dialog settles', async () => {
    const event = invokeEvent(open('main').webContents)
    const opened = Promise.withResolvers<void>()
    const dialog = Promise.withResolvers<{ canceled: boolean; filePaths: string[] }>()
    const path = Promise.withResolvers<string>()
    const latePath = Promise.withResolvers<string>()
    let lookups = 0
    registerRepoFolderPickerHandlers(
      () => null,
      () => (++lookups === 1 ? path.promise : latePath.promise)
    )
    electron.showOpenDialog.mockImplementationOnce(() => {
      opened.resolve()
      return dialog.promise
    })
    const first = electron.ipcHandlers.get('repos:pickFolder')!(event)
    const duringLookup = electron.ipcHandlers.get('repos:pickDirectory')!(event)
    path.resolve('/first')
    await opened.promise
    const duringDialog = electron.ipcHandlers.get('repos:pickFolders')!(event)
    dialog.resolve({ canceled: true, filePaths: [] })
    await first
    latePath.resolve('/late')
    expect(await duringLookup).toBeNull()
    expect(await duringDialog).toEqual([])
    expect(lookups).toBe(1)
    expect(electron.showOpenDialog).toHaveBeenCalledTimes(1)
    await electron.ipcHandlers.get('repos:pickFolder')!(event)
    expect(lookups).toBe(2)
  })

  it('sender class: routes skills IPC, folder picker dialogs, and direct replies to a second full window', async () => {
    const main = open('main')
    const workspace = open('workspace', 'ws-sender')
    const dashboard = open('dashboard')
    const unregistered = new FakeWebContents()

    // 1. Skills IPC accepts both main and a second full window, rejecting companions and unknown senders.
    const skillHandlers = new Map<
      string,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    >()
    withSkillIpcRegistrar(
      {
        handle: (channel, listener) => {
          skillHandlers.set(channel, listener)
        }
      },
      isFullTrustWindowSender,
      () => {
        handleMainWindowSkillIpc('skills:discover', (event) => `discovered:${event.sender.id}`)
        handleMainWindowSkillIpc('skills:bundledPlan', (event) => `planned:${event.sender.id}`)
      }
    )

    expect(skillHandlers.get('skills:discover')?.(invokeEvent(main.webContents))).toBe(
      `discovered:${main.webContents.id}`
    )
    expect(skillHandlers.get('skills:discover')?.(invokeEvent(workspace.webContents))).toBe(
      `discovered:${workspace.webContents.id}`
    )
    expect(skillHandlers.get('skills:bundledPlan')?.(invokeEvent(workspace.webContents))).toBe(
      `planned:${workspace.webContents.id}`
    )
    expect(() =>
      skillHandlers.get('skills:discover')?.(invokeEvent(dashboard.webContents))
    ).toThrow('Unauthorized skill IPC sender')
    expect(() => skillHandlers.get('skills:bundledPlan')?.(invokeEvent(unregistered))).toThrow(
      'Unauthorized skill IPC sender'
    )

    // 2. Folder picker attaches its sheet to the requesting second full window, not main.
    const pickerHandlers = new Map<
      string,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    >()
    registerRepoFolderPickerHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed through to dialog.showOpenDialog
      () => main as unknown as BrowserWindow,
      () => undefined,
      {
        handle: (channel, listener) => {
          pickerHandlers.set(channel, listener)
        }
      }
    )
    await pickerHandlers.get('repos:pickFolder')?.(invokeEvent(workspace.webContents))
    expect(electron.showOpenDialog).toHaveBeenCalledTimes(1)
    expect(electron.showOpenDialog.mock.calls[0]?.[0]).toBe(workspace)

    // 3. Clone progress goes only to the requesting sender, not broadcast to other windows.
    emitCloneProgressFromText(workspace.webContents, 'Receiving objects: 50%\n')
    expect(workspace.webContents.sent).toEqual([
      ['repos:clone-progress', { phase: 'Receiving objects', percent: 50 }]
    ])
    expect(main.webContents.sent).toEqual([])

    // 4. Direct sender helpers resolve and reply only to the second full window.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWebContents implements the id/isDestroyed surface resolveSenderWindow reads
    expect(resolveSenderWindow(workspace.webContents as unknown as WebContents)).toBe(workspace)
    expect(sendToSenderWindow(workspace.webContents, 'test:reply', 42)).toBe(true)
    expect(workspace.webContents.sent.at(-1)).toEqual(['test:reply', 42])
    expect(main.webContents.sent).toEqual([])
  })

  it('focused class: routes menu zoom and view toggles to the focused companion or second full window', () => {
    const main = open('main')
    const workspace = open('workspace', 'ws-focused')
    const dashboard = open('dashboard')

    // Companion focused: zoom applies directly to companion without sending to full windows.
    electron.focused = dashboard
    expect(routeMenuZoomToFocusedWindow('in')).toBe(true)
    expect(dashboard.webContents.zoomLevel).toBeGreaterThan(0)
    expect(main.webContents.sent).toEqual([])
    expect(workspace.webContents.sent).toEqual([])

    // Second full window focused: menu zoom and toggles go to it, not main.
    workspace.focus()
    expect(routeMenuZoomToFocusedWindow('out')).toBe(true)
    expect(sendToFocusedFullWindow('ui:toggleLeftSidebar')).toBe(true)
    expect(workspace.webContents.sent).toEqual([['terminal:zoom', 'out'], ['ui:toggleLeftSidebar']])
    expect(main.webContents.sent).toEqual([])

    // Focus leaves to menu bar / DevTools (null): last-focused second full window still receives it.
    electron.focused = null
    expect(routeMenuZoomToFocusedWindow('reset')).toBe(true)
    expect(workspace.webContents.sent.at(-1)).toEqual(['terminal:zoom', 'reset'])
    expect(main.webContents.sent).toEqual([])
  })

  it('main class: sends strictly to main even while a second full window is focused', () => {
    const main = open('main')
    const workspace = open('workspace', 'ws-main-only')
    const dashboard = open('dashboard')
    workspace.focus()

    expect(sendToMainWindow('ui:openSettings')).toBe(true)
    expect(main.webContents.sent).toEqual([['ui:openSettings']])
    expect(workspace.webContents.sent).toEqual([])
    expect(dashboard.webContents.sent).toEqual([])

    // Dashboard snapshot publication and getPopoutOpen stay main-only so a second window cannot become a second publisher.
    const dashboardHandlers = new Map<
      string,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    >()
    const fakeStore = {
      getSettings: () => ({ experimentalAgentDashboardPopout: true }),
      onSettingsChanged: () => () => {},
      getUI: () => ({}),
      onUIChanged: () => () => {}
    }
    registerDashboardPopoutHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dashboard handlers read only settings/ui accessors on fakeStore
      fakeStore as unknown as Store,
      undefined,
      {
        handle: (channel, listener) => {
          dashboardHandlers.set(channel, listener)
        }
      }
    )
    expect(dashboardHandlers.get('dashboard:getPopoutOpen')?.(invokeEvent(main.webContents))).toBe(
      true
    )
    expect(
      dashboardHandlers.get('dashboard:getPopoutOpen')?.(invokeEvent(workspace.webContents))
    ).toBe(false)
    dashboardHandlers.get('dashboard:publishSnapshot')?.(invokeEvent(workspace.webContents), {
      cards: []
    })
    expect(dashboard.webContents.sent).toEqual([])

    main.close()
    expect(sendToMainWindow('ui:openSettings')).toBe(false)
    expect(workspace.webContents.sent).toEqual([])
  })

  it('keeps process-scoped app:reload registered across main replacement and window closes', () => {
    const oldMain = open('main')
    const workspace = open('workspace', 'ws-reload')
    registerAppReloadHandler()
    expect(electron.ipcHandlers.has('app:reload')).toBe(true)

    // Replacing main while a workspace window stays open keeps the single process-scoped handler intact.
    const newMain = open('main')
    registerAppReloadHandler()
    oldMain.close()
    expect(electron.ipcHandlers.has('app:reload')).toBe(true)

    newMain.close()
    expect(electron.ipcHandlers.has('app:reload')).toBe(true)
    workspace.close()
    expect(electron.ipcHandlers.has('app:reload')).toBe(true)
  })

  it('all-window class: broadcasts to all full windows, excludes companions and optional sender', () => {
    const main = open('main')
    const workspace = open('workspace', 'ws-broadcast')
    const project = open('project', 'proj-broadcast')
    const dashboard = open('dashboard')
    const space = open('space')

    expect(sendToAllFullWindows('ui:stateChanged', { statusBarVisible: false })).toBe(3)
    expect(main.webContents.sent).toEqual([['ui:stateChanged', { statusBarVisible: false }]])
    expect(workspace.webContents.sent).toEqual([['ui:stateChanged', { statusBarVisible: false }]])
    expect(project.webContents.sent).toEqual([['ui:stateChanged', { statusBarVisible: false }]])
    expect(dashboard.webContents.sent).toEqual([])
    expect(space.webContents.sent).toEqual([])

    // Mutation from the second full window reaches main and project, excluding the sender itself.
    broadcastGitHubWorkItemMutation(
      { repoPath: '/repo', type: 'pr', number: 12 },
      workspace.webContents.id
    )
    expect(main.webContents.sent.at(-1)).toEqual([
      'gh:workItemMutated',
      { repoPath: '/repo', type: 'pr', number: 12 }
    ])
    expect(project.webContents.sent.at(-1)).toEqual([
      'gh:workItemMutated',
      { repoPath: '/repo', type: 'pr', number: 12 }
    ])
    expect(workspace.webContents.sent).toHaveLength(1)

    // sendToOtherFullWindows without an excluded id behaves like sendToAllFullWindows.
    expect(sendToOtherFullWindows(undefined, 'repos:changed')).toBe(3)
    expect(workspace.webContents.sent.at(-1)).toEqual(['repos:changed'])

    // Fallback sends once to each registered full window (no duplicate to main) and covers unregistered mocks.
    const unregistered = new FakeWindow()
    expect(
      sendToAllFullWindowsOrFallback(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements the fallback window surface
        main as unknown as BrowserWindow,
        'worktrees:changed',
        { repoId: 'r1' }
      )
    ).toBe(3)
    expect(
      main.webContents.sent.filter(([channel]) => channel === 'worktrees:changed')
    ).toHaveLength(1)
    expect(
      sendToAllFullWindowsOrFallback(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements the fallback window surface
        unregistered as unknown as BrowserWindow,
        'worktrees:changed',
        { repoId: 'r2' }
      )
    ).toBe(4)
    expect(unregistered.webContents.sent).toEqual([['worktrees:changed', { repoId: 'r2' }]])
  })
})
