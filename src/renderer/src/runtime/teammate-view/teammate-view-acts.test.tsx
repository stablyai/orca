// @vitest-environment happy-dom

import { act, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { toWebTerminalSurfaceTabId } from '../../../../shared/workspace-layout/terminal-surface-id'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { useTeammateViewMirror } from './teammate-view-mirror'
import { endTeammateView, viewTeammateWorkspace } from './teammate-view-owner'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { handleTerminalWorkspaceKeyDown } from '@/components/terminal/keyboard-shortcuts/terminal-workspace-keydown'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { reorderTabInGroup } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { splitTerminalPaneWithInheritedCwd } from '@/components/terminal-pane/layout/split/terminal-pane-split-with-inherited-cwd'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import {
  clearClientHostedBrowserRowSelection,
  selectClientHostedBrowserRow
} from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import {
  ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT,
  type EditorRequestFileCloseDetail
} from '@/components/editor/autosave/editor-autosave'
import { useTabGroupCreationCommands } from '@/components/tab-group/workspace-model/useTabGroupCreationCommands'
import { useTabGroupTabCloseCommands } from '@/components/tab-group/workspace-model/useTabGroupTabCloseCommands'
import { TeammateViewingRow } from '@/components/bots/people/TeammateViewingRow'
import type { TerminalActivationController } from '@/components/terminal/tab-lifecycle/use-terminal-activation-actions'
import type { Bot } from '../../../../shared/bot-types'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import { closeViewedTeammatePane } from './teammate-view-close'
import { createViewedTeammateTerminal } from './teammate-view-mutations'

const HOME = 'folder:home-1'
const VIEW_A = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'acct-a'
})
const VIEW_B = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'acct-b'
})
const PTY_A = `${VIEW_A}@@serve-1`

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every Bot field read by teammate-view code.
const BOT: Bot = stampBotHost(LOCAL_EXECUTION_HOST_ID, {
  id: 'bot-1',
  name: 'Helper',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'bot-1',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'owner-home-chat',
  createdAt: 1,
  updatedAt: 1,
  share: {
    people: [
      { accountId: 'acct-a', name: 'Alice', email: 'alice@example.com' },
      { accountId: 'acct-b', name: 'Bob', email: 'bob@example.com' }
    ]
  }
} as unknown as Bot)

const mateFrame = {
  worktree: HOME,
  publicationEpoch: 'renderer:epoch-1',
  snapshotVersion: 4,
  activeGroupId: 'host-g-1',
  activeTabId: 'mate-t1::leaf-1',
  activeTabType: 'terminal',
  tabGroups: [
    {
      id: 'host-g-1',
      activeTabId: 'mate-t1',
      tabOrder: ['mate-t1', 'mate-doc-1', 'mate-page-1']
    }
  ],
  tabs: [
    {
      type: 'terminal',
      id: 'mate-t1::leaf-1',
      parentTabId: 'mate-t1',
      leafId: 'leaf-1',
      title: 'Mate Terminal',
      customTitle: null,
      ptyId: PTY_A,
      parentLayout: {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': PTY_A }
      },
      isActive: true,
      status: 'ready',
      terminal: 'term_handle-mate-1'
    },
    {
      type: 'markdown',
      id: 'mate-doc-1',
      title: 'notes.md',
      filePath: '/home/bot-1/notes.md',
      relativePath: 'notes.md',
      language: 'markdown',
      mode: 'edit',
      isDirty: false,
      isActive: false,
      sourceFileId: 'mate-doc-1',
      sourceFilePath: '/home/bot-1/notes.md',
      sourceRelativePath: 'notes.md',
      documentVersion: 'v1'
    },
    {
      type: 'browser',
      id: 'mate-page-1',
      title: 'Preview',
      browserWorkspaceId: 'mate-page-1',
      browserPageId: 'mate-page-1',
      browserProfileId: 'default',
      placement: {
        kind: 'client',
        browserHostClientId: 'client-1',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      url: 'https://example.com/',
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false,
      clientHost: { deviceName: 'Laptop', offline: false }
    }
  ]
}

type RpcCall = { method: string; params?: Record<string, unknown> }

function setupHostHarness() {
  const calls: RpcCall[] = []
  const subscribers = new Map<string, (response: unknown) => void>()
  const callMock = vi.fn(async (req: RpcCall) => {
    calls.push(req)
    if (req.method === 'session.tabs.createTerminal') {
      // Real RuntimeMobileSessionCreateTerminalResult shape returned by the host.
      return {
        ok: true,
        result: {
          tab: {
            type: 'terminal',
            id: 'mate-created-1::leaf-1',
            parentTabId: 'mate-created-1',
            leafId: 'leaf-1',
            title: 'Terminal',
            ptyId: `${VIEW_A}@@serve-2`,
            isActive: true,
            status: 'ready',
            terminal: 'term_handle-mate-2'
          },
          publicationEpoch: 'renderer:epoch-1',
          snapshotVersion: 5
        }
      }
    }
    return { ok: true, result: { updated: true, closed: true, moved: true } }
  })
  const subscribeMock = vi.fn(async (req: RpcCall, listener: (response: unknown) => void) => {
    const person = req.params?.person
    const accountId =
      typeof person === 'object' &&
      person !== null &&
      'accountId' in person &&
      typeof person.accountId === 'string'
        ? person.accountId
        : ''
    subscribers.set(accountId, listener)
    return { unsubscribe: vi.fn() }
  })
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      call: callMock,
      subscribe: subscribeMock
    },
    pty: {
      kill: vi.fn()
    }
  })
  setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([BOT], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)

  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'terminal',
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'home-1',
        name: 'Helper',
        folderPath: '/home/bot-1',
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ]
  })
  useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
  const homeTab1 = useAppStore.getState().createTab(HOME)
  const homeTab2 = useAppStore.getState().createTab(HOME)
  useAppStore.getState().setActiveTab(homeTab1.id)
  useAppStore.getState().setActiveTabType('terminal', HOME)

  const mirror = renderHook(() => useTeammateViewMirror())

  const enterMateA = async () => {
    act(() => viewTeammateWorkspace(BOT, 'acct-a', 'people-row'))
    await vi.waitFor(() => expect(subscribers.has('acct-a')).toBe(true))
    act(() => {
      subscribers.get('acct-a')?.({ ok: true, result: { type: 'snapshot', ...mateFrame } })
    })
  }

  return { calls, callMock, subscribers, homeTab1, homeTab2, mirror, enterMateA }
}

function homeSnapshot() {
  const s = useAppStore.getState()
  return {
    tabs: (s.tabsByWorktree[HOME] ?? []).map((t) => ({ id: t.id, customTitle: t.customTitle })),
    unified: (s.unifiedTabsByWorktree[HOME] ?? []).map((t) => t.id),
    groupOrder: (s.groupsByWorktree[HOME] ?? []).map((g) => ({
      id: g.id,
      activeTabId: g.activeTabId,
      tabOrder: g.tabOrder
    })),
    activeTabId: s.activeTabIdByWorktree[HOME],
    files: s.openFiles.filter((f) => f.worktreeId === HOME).map((f) => f.relativePath)
  }
}

function keyboardController(): TerminalActivationController {
  const s = useAppStore.getState()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements every controller field handleTerminalWorkspaceKeyDown reads.
  return {
    activeWorktreeId: s.activeWorktreeId,
    handleCloseAllFiles: vi.fn(),
    handleNewBrowserTab: vi.fn(),
    handleNewBrowserTabSplitRight: vi.fn(),
    handleNewFile: vi.fn(),
    handleNewSimulatorTab: vi.fn(),
    handleNewTab: () => {
      const current = useAppStore.getState()
      const groupId = current.activeWorktreeId
        ? (current.activeGroupIdByWorktree[current.activeWorktreeId] ?? '')
        : ''
      void current.openNewTerminalTabInActiveWorkspace(groupId)
    },
    keybindings: {},
    mobileEmulatorEnabled: false,
    terminalShortcutPolicy: 'orca-first'
  } as unknown as TerminalActivationController
}

afterEach(() => {
  clearClientHostedBrowserRowSelection()
  setLocalRuntimeCapabilitiesForTests(null)
  publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('teammate workspace real paths: actions, mutations, Back and owner parity', () => {
  it('(a, b) with K active, real paths act on K and reach K on the host without touching Home', async () => {
    const { calls, enterMateA, mirror } = setupHostHarness()
    const homeBefore = homeSnapshot()

    await enterMateA()
    expect(useAppStore.getState().activeWorktreeId).toBe(VIEW_A)
    const mateGroupId = useAppStore.getState().groupsByWorktree[VIEW_A]![0]!.id
    const mateTermId = toWebTerminalSurfaceTabId('mate-t1')
    const mateDocTab = (useAppStore.getState().unifiedTabsByWorktree[VIEW_A] ?? []).find(
      (t) => t.contentType === 'editor'
    )!

    // 1. Cmd+T through the real workspace keydown handler -> session.tabs.createTerminal for K
    handleTerminalWorkspaceKeyDown(
      new KeyboardEvent('keydown', { key: 't', metaKey: true, cancelable: true }),
      keyboardController(),
      'darwin'
    )
    await vi.waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'session.tabs.createTerminal',
          params: expect.objectContaining({
            person: { accountId: 'acct-a' },
            activate: true
          })
        })
      )
    )

    // 2. Tab-bar "+" (newTerminalTab and newTerminalWithShell) -> session.tabs.createTerminal with host group
    calls.length = 0
    const creation = renderHook(() =>
      useTabGroupCreationCommands({
        groupId: mateGroupId,
        worktreeId: VIEW_A,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useTabGroupCreationCommands reads only mobileEmulatorEnabled from worktreeState.
        worktreeState: { mobileEmulatorEnabled: false } as never
      })
    )
    creation.result.current.newTerminalTab()
    creation.result.current.newTerminalWithShell('/bin/zsh')
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.method === 'session.tabs.createTerminal')).toHaveLength(2)
    )
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'session.tabs.createTerminal',
        params: expect.objectContaining({
          person: { accountId: 'acct-a' },
          targetGroupId: 'host-g-1',
          shell: '/bin/zsh'
        })
      })
    )
    creation.unmount()

    // 2b. Split-on-create reads response.result.tab.parentTabId from the real host shape and sends session.tabs.move { kind: 'split' }
    calls.length = 0
    await createViewedTeammateTerminal(VIEW_A, {
      split: { sourceGroupId: mateGroupId, splitDirection: 'right' }
    })
    expect(calls).toContainEqual({
      method: 'session.tabs.move',
      params: expect.objectContaining({
        person: { accountId: 'acct-a' },
        kind: 'split',
        tabId: 'mate-created-1',
        targetGroupId: 'host-g-1',
        splitDirection: 'right'
      })
    })

    // 3. Cmd+1..9 -> switches active tab inside K, never touches Home
    expect(activateTabNumberShortcut(1)).toBe(true)
    expect(useAppStore.getState().groupsByWorktree[VIEW_A]![0]!.activeTabId).toBe(mateDocTab.id)
    expect(activateTabNumberShortcut(0)).toBe(true)
    expect(useAppStore.getState().groupsByWorktree[VIEW_A]![0]!.activeTabId).toBe(mateTermId)

    // 4. Drag-reorder -> reorders K and sends session.tabs.move { kind: 'reorder', person }
    calls.length = 0
    reorderTabInGroup(VIEW_A, {
      kind: 'reorder',
      tabId: mateDocTab.id,
      groupId: mateGroupId,
      tabOrder: [mateDocTab.id, mateTermId]
    })
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'session.tabs.move',
        params: expect.objectContaining({
          person: { accountId: 'acct-a' },
          kind: 'reorder',
          tabId: 'mate-doc-1',
          targetGroupId: 'host-g-1',
          tabOrder: ['mate-doc-1', 'mate-t1']
        })
      })
    )

    // 5. Split terminal pane -> sends terminal.split with mate's host handle, never splits locally
    calls.length = 0
    const localSplit = vi.fn()
    splitTerminalPaneWithInheritedCwd({
      worktreeId: VIEW_A,
      tabId: mateTermId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teammate split returns before reading PaneManager methods; stub verifies splitPane is not called.
      manager: { splitPane: localSplit } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: split reads only getPtyId() from the transport entry.
      paneTransports: new Map([[1, { getPtyId: () => PTY_A } as never]]),
      paneCwdMap: new Map(),
      fallbackCwd: '/home/bot-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teammate split reads only pane.id and pane.leafId.
      pane: { id: 1, leafId: 'leaf-1', terminal: {} } as never,
      direction: 'vertical',
      source: 'keyboard'
    })
    expect(localSplit).not.toHaveBeenCalled()
    expect(calls).toContainEqual({
      method: 'terminal.split',
      params: expect.objectContaining({
        terminal: 'term_handle-mate-1',
        direction: 'vertical'
      })
    })

    // 6. Open file on K -> sends session.tabs.openFile with person, never adds local file to Home
    calls.length = 0
    useAppStore.getState().openFile({
      filePath: '/home/bot-1/README.md',
      relativePath: 'README.md',
      worktreeId: VIEW_A,
      language: 'markdown',
      mode: 'edit'
    })
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'session.tabs.openFile',
        params: expect.objectContaining({
          person: { accountId: 'acct-a' },
          relativePath: 'README.md',
          mode: 'edit'
        })
      })
    )

    // 7. Editor save provenance on K -> resolves to physical Home on local host
    const mateOpenFile = useAppStore.getState().openFiles.find((f) => f.worktreeId === VIEW_A)!
    const provenance = captureEditorFileOperationProvenance(
      useAppStore.getState(),
      mateOpenFile.worktreeId,
      mateOpenFile.runtimeEnvironmentId,
      true
    )
    const route = assertEditorFileOperationCurrent(
      useAppStore.getState(),
      mateOpenFile.worktreeId,
      provenance
    )
    expect(route.executionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(route.runtimeEnvironmentId).toBeNull()

    // 8. Rename / pin / color on K -> sends session.tabs.setTabProps with person
    calls.length = 0
    useAppStore.getState().setTabCustomTitle(mateTermId, 'Mate Renamed')
    useAppStore.getState().pinTab(mateTermId)
    useAppStore.getState().setTabColor(mateTermId, '#ff0000')
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.method === 'session.tabs.setTabProps')).toHaveLength(3)
    )
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'session.tabs.setTabProps',
        params: expect.objectContaining({
          person: { accountId: 'acct-a' },
          tabId: 'mate-t1',
          customTitle: 'Mate Renamed'
        })
      })
    )

    // 9. Context menu close on K -> sends session.tabs.close with person
    calls.length = 0
    const closeCommands = renderHook(() => useTabGroupTabCloseCommands({ worktreeId: VIEW_A }))
    closeCommands.result.current.closeItem(mateDocTab.id)
    expect(calls).toContainEqual({
      method: 'session.tabs.close',
      params: expect.objectContaining({
        person: { accountId: 'acct-a' },
        tabId: 'mate-doc-1',
        reason: 'user'
      })
    })
    closeCommands.unmount()

    // 10. Cmd+W on selected client-hosted browser page row -> closes page in K's host list
    calls.length = 0
    selectClientHostedBrowserRow({
      worktreeId: VIEW_A,
      groupId: mateGroupId,
      browserPageId: 'mate-page-1',
      groupActiveTabIdAtSelection: mateTermId
    })
    handleTerminalWorkspaceKeyDown(
      new KeyboardEvent('keydown', { key: 'w', metaKey: true, cancelable: true }),
      keyboardController(),
      'darwin'
    )
    expect(calls).toContainEqual({
      method: 'session.tabs.close',
      params: expect.objectContaining({
        person: { accountId: 'acct-a' },
        tabId: 'mate-page-1',
        reason: 'user'
      })
    })
    clearClientHostedBrowserRowSelection()

    // 11. Cmd+W on terminal tab (non-terminal context) + split pane close
    calls.length = 0
    handleTerminalWorkspaceKeyDown(
      new KeyboardEvent('keydown', { key: 'w', metaKey: true, cancelable: true }),
      keyboardController(),
      'darwin'
    )
    expect(calls).toContainEqual({
      method: 'session.tabs.close',
      params: expect.objectContaining({
        person: { accountId: 'acct-a' },
        tabId: 'mate-t1',
        reason: 'user'
      })
    })
    closeViewedTeammatePane(VIEW_A, mateTermId, 'leaf-1')
    expect(calls).toContainEqual({
      method: 'session.tabs.close',
      params: expect.objectContaining({
        person: { accountId: 'acct-a' },
        tabId: 'mate-t1::leaf-1',
        reason: 'user'
      })
    })

    // Home was NEVER touched by any of the 11 actions above.
    expect(homeSnapshot()).toEqual(homeBefore)
    mirror.unmount()
  })

  it('(c) Back and Esc restore exact previous workspace and tab, and dirty edits prompt before leaving', async () => {
    const { enterMateA, subscribers, homeTab1, mirror } = setupHostHarness()
    await enterMateA()

    // Switch A -> B, then press Back button in TeammateViewingRow -> restores original Home & homeTab1.
    act(() => viewTeammateWorkspace(BOT, 'acct-b', 'people-row'))
    await vi.waitFor(() => expect(subscribers.has('acct-b')).toBe(true))
    expect(useAppStore.getState().activeWorktreeId).toBe(VIEW_B)

    const view = render(
      <TooltipProvider>
        <TeammateViewingRow view={VIEW_B} />
      </TooltipProvider>
    )
    act(() => {
      view.getByRole('button', { name: 'Back' }).click()
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe(homeTab1.id)
    view.unmount()

    // Re-enter A, mark mate's editor file dirty, press Esc -> prompts first; Cancel keeps A open; Discard leaves.
    await enterMateA()
    const mateFile = useAppStore.getState().openFiles.find((f) => f.worktreeId === VIEW_A)!
    useAppStore.getState().markFileDirty(mateFile.id, true)
    const prompts: EditorRequestFileCloseDetail[] = []
    const onPrompt = (event: Event): void => {
      if (event instanceof CustomEvent) {
        prompts.push(event.detail)
      }
    }
    window.addEventListener(ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT, onPrompt)

    const row = render(
      <TooltipProvider>
        <TeammateViewingRow view={VIEW_A} />
      </TooltipProvider>
    )
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.fileId).toBe(mateFile.id)
    // Before user settles the prompt (or on Cancel), still viewing A.
    expect(useAppStore.getState().activeWorktreeId).toBe(VIEW_A)

    act(() => prompts[0]?.onClosed?.())
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe(homeTab1.id)

    window.removeEventListener(ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT, onPrompt)
    row.unmount()
    mirror.unmount()
  })

  it('(f) owner behavior when not viewing is byte-identical with zero person RPCs', async () => {
    const { calls, homeTab1, homeTab2, mirror } = setupHostHarness()
    const homeGroupId = useAppStore.getState().groupsByWorktree[HOME]![0]!.id
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)

    // Cmd+1..9 switches owner's tabs locally.
    expect(activateTabNumberShortcut(1)).toBe(true)
    expect(useAppStore.getState().activeTabId).toBe(homeTab2.id)
    expect(activateTabNumberShortcut(0)).toBe(true)
    expect(useAppStore.getState().activeTabId).toBe(homeTab1.id)

    // Reorder reorders owner's group locally.
    reorderTabInGroup(HOME, {
      kind: 'reorder',
      tabId: homeTab2.id,
      groupId: homeGroupId,
      tabOrder: [homeTab2.id, homeTab1.id]
    })
    expect(useAppStore.getState().groupsByWorktree[HOME]![0]!.tabOrder).toEqual([
      homeTab2.id,
      homeTab1.id
    ])

    // Open file creates a local OpenFile in Home.
    useAppStore.getState().openFile({
      filePath: '/home/bot-1/local.md',
      relativePath: 'local.md',
      worktreeId: HOME,
      language: 'markdown',
      mode: 'edit'
    })
    expect(
      useAppStore
        .getState()
        .openFiles.some((f) => f.worktreeId === HOME && f.relativePath === 'local.md')
    ).toBe(true)

    // Cmd+T creates a local terminal tab in Home.
    const countBefore = (useAppStore.getState().tabsByWorktree[HOME] ?? []).length
    await useAppStore.getState().openNewTerminalTabInActiveWorkspace(homeGroupId)
    expect((useAppStore.getState().tabsByWorktree[HOME] ?? []).length).toBe(countBefore + 1)

    // Cmd+W closes the newly created active terminal tab locally.
    expect(dispatchWorkspaceTabCommand({ type: 'close' })).toBe(true)
    expect((useAppStore.getState().tabsByWorktree[HOME] ?? []).length).toBe(countBefore)

    // Zero person-scoped RPCs were sent for any owner action.
    expect(calls.filter((c) => c.params && 'person' in c.params)).toEqual([])
    expect(calls).toEqual([])
    endTeammateView(HOME, 'back')
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    mirror.unmount()
  })
})
