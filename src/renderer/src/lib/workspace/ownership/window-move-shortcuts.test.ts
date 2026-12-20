// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import { bindingsOverlap } from '../../../../../shared/keybindings/effective'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { i18n } from '@/i18n/i18n'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import type { ClaimResult } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  DEFERRED_APP_ACTIONS_NO_PLUGINS,
  DEFERRED_APP_ACTIONS_WITH_PLUGINS
} from '@/hooks/app-commands/global-keybinding-fast-path'
import { setWindowOwnershipSnapshot } from './window-ownership-client'
import {
  moveActiveTabToNewWindow,
  resolveActiveTabToMoveToNewWindow
} from './move-active-tab-to-new-window'
import type * as BotCatalog from '@/lib/bot-catalog'
import type * as TabWindowMoves from './tab-window-moves'
import type * as WindowOwnershipRpc from './window-ownership-rpc'
import {
  canMoveActiveWorkspaceToNewWindow,
  canMoveCurrentWindowBackToMainWindow,
  createWindowMoveCommandHandlers,
  moveActiveWorkspaceToNewWindow,
  moveCurrentWindowBackToMainWindow
} from './window-move-shortcuts'

const mocks = vi.hoisted(() => {
  const hostBots: Bot[] = []
  return {
    claimWindowItem: vi.fn<typeof WindowOwnershipRpc.claimWindowItem>(),
    releaseWindowItem: vi.fn<typeof WindowOwnershipRpc.releaseWindowItem>(),
    moveTabToNewWindow: vi.fn<typeof TabWindowMoves.moveTabToNewWindow>(),
    hostBots,
    botsEnabled: true
  }
})

vi.mock('./window-ownership-rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowOwnershipRpc>()
  return {
    ...actual,
    claimWindowItem: mocks.claimWindowItem,
    releaseWindowItem: mocks.releaseWindowItem
  }
})

vi.mock('./tab-window-moves', async (importOriginal) => {
  const actual = await importOriginal<typeof TabWindowMoves>()
  return {
    ...actual,
    moveTabToNewWindow: mocks.moveTabToNewWindow
  }
})

vi.mock('@/lib/bot-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof BotCatalog>()
  return {
    ...actual,
    readHostBots: () => mocks.hostBots,
    readBots: () => mocks.hostBots,
    readBotsEnabled: () => mocks.botsEnabled
  }
})

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn()
  }
}))

const initialStoreState = useAppStore.getState()

const WORKTREE_ID = 'repo-1::/tmp/repo-1'
const SECOND_WORKTREE_ID = 'repo-1::/tmp/repo-1-child'
const BOT_FOLDER_ID = 'bot-folder-1'
const BOT_WORKTREE_ID = folderWorkspaceKey(BOT_FOLDER_ID)
const BOT_HOME_SESSION_ID = 'bot-home-session-1'

function makeBot(folderWorkspaceId: string): Bot {
  return BotSchema.parse({
    id: 'bot-1',
    name: 'Helper Bot',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'helper-bot',
    folderWorkspaceId,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: {
      needsPermission: false,
      taskComplete: false,
      couldNotFinish: false
    },
    members: [],
    slack: null,
    chatSessionId: BOT_HOME_SESSION_ID,
    createdAt: 1,
    updatedAt: 1
  })
}

function setWindowIdentity(windowKey: string, windowKind: string): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      ownership: { windowKey, windowKind }
    }
  })
}

function seedWorktreeStore(worktreeId: string | null = WORKTREE_ID): void {
  useAppStore.setState({
    activeView: 'terminal',
    activeModal: 'none',
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    repos: [
      {
        id: 'repo-1',
        path: '/tmp/repo-1',
        displayName: 'Repo 1',
        badgeColor: '#000000',
        addedAt: 1
      }
    ],
    worktreesByRepo: {
      'repo-1': [
        {
          id: WORKTREE_ID,
          repoId: 'repo-1',
          path: '/tmp/repo-1',
          head: 'abc',
          branch: 'main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1
        },
        {
          id: SECOND_WORKTREE_ID,
          repoId: 'repo-1',
          path: '/tmp/repo-1-child',
          head: 'def',
          branch: 'feat',
          isBare: false,
          isMainWorktree: false,
          displayName: 'feat',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 1,
          lastActivityAt: 1
        }
      ]
    },
    folderWorkspaces: [
      {
        id: BOT_FOLDER_ID,
        projectGroupId: 'group-bots',
        name: 'Helper Bot',
        folderPath: '/tmp/bots/helper-bot',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 1
      }
    ],
    projectGroups: [
      {
        id: 'group-bots',
        name: 'Bots',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 1
      }
    ],
    activeGroupIdByWorktree: {
      [WORKTREE_ID]: 'group-1',
      [BOT_WORKTREE_ID]: 'group-bot'
    },
    groupsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: 'group-1',
          worktreeId: WORKTREE_ID,
          activeTabId: 'tab-1',
          tabOrder: ['tab-1', 'tab-2']
        }
      ],
      [BOT_WORKTREE_ID]: [
        {
          id: 'group-bot',
          worktreeId: BOT_WORKTREE_ID,
          activeTabId: 'bot-home-tab',
          tabOrder: ['bot-home-tab']
        }
      ]
    },
    unifiedTabsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: 'tab-1',
          entityId: 'pty-1',
          worktreeId: WORKTREE_ID,
          groupId: 'group-1',
          contentType: 'terminal',
          label: 'Shell 1',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        },
        {
          id: 'tab-2',
          entityId: 'pty-2',
          worktreeId: WORKTREE_ID,
          groupId: 'group-1',
          contentType: 'terminal',
          label: 'Shell 2',
          customLabel: null,
          color: null,
          sortOrder: 1,
          createdAt: 2
        }
      ],
      [BOT_WORKTREE_ID]: [
        {
          id: 'bot-home-tab',
          entityId: BOT_HOME_SESSION_ID,
          worktreeId: BOT_WORKTREE_ID,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          groupId: 'group-bot',
          contentType: 'agent-session',
          label: 'Home',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  })
}

describe('window move keybindings and handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState(initialStoreState, true)
    mocks.hostBots = []
    mocks.botsEnabled = true
    mocks.claimWindowItem.mockResolvedValue({ ok: true, windowKey: 'win-2' })
    mocks.releaseWindowItem.mockResolvedValue(true)
    mocks.moveTabToNewWindow.mockResolvedValue({ ok: true, windowKey: 'tab-win-1' })
    setWindowIdentity(MAIN_WINDOW_KEY, 'main')
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    document.body.innerHTML = ''
    seedWorktreeStore()
  })

  afterEach(() => {
    useAppStore.setState(initialStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    document.body.innerHTML = ''
  })

  it('registers all 3 actions as unbound-by-default and includes them in deferred app action lists', () => {
    const ids: readonly KeybindingActionId[] = [
      'window.moveWorkspaceToNewWindow',
      'window.moveTabToNewWindow',
      'window.moveBackToMainWindow'
    ]
    for (const id of ids) {
      const def = KEYBINDING_DEFINITIONS.find((entry) => entry.id === id)
      expect(def).toBeDefined()
      expect(def?.defaultBindings).toEqual({ darwin: [], linux: [], win32: [] })
      expect(DEFERRED_APP_ACTIONS_WITH_PLUGINS).toContain(id)
      expect(DEFERRED_APP_ACTIONS_NO_PLUGINS).toContain(id)
    }
  })

  it('guards workspace move eligibility for non-terminal views, floating workspace, unresolved host, and secondary self-move', () => {
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(true)

    useAppStore.setState({ activeView: 'settings' })
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(false)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID
    })
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(false)

    useAppStore.setState({ activeView: 'terminal', activeWorktreeId: 'unknown::/tmp/nope' })
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(false)

    // Secondary workspace window viewing its own primary workspace cannot self-move.
    useAppStore.setState({ activeView: 'terminal', activeWorktreeId: WORKTREE_ID })
    setWindowIdentity('win-ws-1', 'workspace')
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: 'win-ws-1',
            claims: [
              {
                kind: 'workspace',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: WORKTREE_ID
              }
            ]
          }
        ],
        ownerByWorkspace: {}
      },
      { hydrated: true }
    )
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(false)

    // Viewing another workspace inside the same secondary window remains eligible.
    useAppStore.setState({ activeWorktreeId: SECOND_WORKTREE_ID })
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(true)

    // Secondary bot window viewing its own bot home cannot self-move.
    useAppStore.setState({ activeWorktreeId: BOT_WORKTREE_ID })
    setWindowIdentity('win-bot-1', 'bot')
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: 'win-bot-1',
            claims: [
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                homeWorkspaceKey: BOT_WORKTREE_ID,
                botId: 'bot-1'
              }
            ]
          }
        ],
        ownerByWorkspace: {}
      },
      { hydrated: true }
    )
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(false)
  })

  it('classifies bot homes as bot claims and normal workspaces as workspace claims', async () => {
    expect(moveActiveWorkspaceToNewWindow()).toBe(true)
    expect(mocks.claimWindowItem).toHaveBeenCalledWith(
      {
        kind: 'workspace',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WORKTREE_ID
      },
      'new-window',
      { select: true }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    mocks.claimWindowItem.mockClear()
    mocks.hostBots = [makeBot(BOT_FOLDER_ID)]
    useAppStore.setState({ activeWorktreeId: BOT_WORKTREE_ID })
    expect(moveActiveWorkspaceToNewWindow()).toBe(true)
    expect(mocks.claimWindowItem).toHaveBeenCalledWith(
      {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: BOT_WORKTREE_ID,
        botId: 'bot-1'
      },
      'new-window',
      { select: true }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('deduplicates concurrent workspace moves while a move is in flight and handles refusal toasts', async () => {
    let resolveMove: ((result: ClaimResult) => void) | undefined
    mocks.claimWindowItem.mockImplementationOnce(
      () =>
        new Promise<ClaimResult>((resolve) => {
          resolveMove = resolve
        })
    )

    expect(moveActiveWorkspaceToNewWindow()).toBe(true)
    expect(moveActiveWorkspaceToNewWindow()).toBe(false)
    expect(mocks.claimWindowItem).toHaveBeenCalledTimes(1)

    // commit_failed skips duplicate toast.
    resolveMove?.({ ok: false, code: 'commit_failed' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(toast.error).not.toHaveBeenCalled()

    // Non-commit_failed refusal shows toast.
    mocks.claimWindowItem.mockResolvedValueOnce({ ok: false, code: 'workspace_archived' })
    expect(moveActiveWorkspaceToNewWindow()).toBe(true)
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Bot refusal uses bot refusal copy.
    mocks.hostBots = [makeBot(BOT_FOLDER_ID)]
    useAppStore.setState({ activeWorktreeId: BOT_WORKTREE_ID })
    mocks.claimWindowItem.mockResolvedValueOnce({ ok: false, code: 'busy' })
    expect(moveActiveWorkspaceToNewWindow()).toBe(true)
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Bot is already moving between windows.')
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('guards tab move eligibility for last tab in tab window and bot home tab, and returns boolean', () => {
    expect(resolveActiveTabToMoveToNewWindow()).toEqual({
      ref: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WORKTREE_ID },
      tabId: 'tab-1'
    })
    expect(moveActiveTabToNewWindow()).toBe(true)
    expect(mocks.moveTabToNewWindow).toHaveBeenCalledWith(
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WORKTREE_ID },
      'tab-1'
    )

    // Last tab in a tab window is ineligible.
    setWindowIdentity('tab-win-1', 'tab')
    useAppStore.setState({
      unifiedTabsByWorktree: {
        ...useAppStore.getState().unifiedTabsByWorktree,
        [WORKTREE_ID]: [useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID][0]]
      }
    })
    expect(resolveActiveTabToMoveToNewWindow()).toBeNull()
    expect(moveActiveTabToNewWindow()).toBe(false)

    // Locked bot Home tab is ineligible.
    setWindowIdentity(MAIN_WINDOW_KEY, 'main')
    mocks.hostBots = [makeBot(BOT_FOLDER_ID)]
    useAppStore.setState({ activeWorktreeId: BOT_WORKTREE_ID })
    expect(resolveActiveTabToMoveToNewWindow()).toBeNull()
    expect(moveActiveTabToNewWindow()).toBe(false)
  })

  it('allows Move Back only in secondary windows and deduplicates concurrent releases', async () => {
    expect(canMoveCurrentWindowBackToMainWindow()).toBe(false)
    expect(moveCurrentWindowBackToMainWindow()).toBe(false)
    expect(mocks.releaseWindowItem).not.toHaveBeenCalled()

    setWindowIdentity('win-sec-1', 'workspace')
    expect(canMoveCurrentWindowBackToMainWindow()).toBe(true)

    let resolveRelease: ((ok: boolean) => void) | undefined
    mocks.releaseWindowItem.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRelease = resolve
        })
    )

    expect(moveCurrentWindowBackToMainWindow()).toBe(true)
    expect(moveCurrentWindowBackToMainWindow()).toBe(false)
    expect(mocks.releaseWindowItem).toHaveBeenCalledTimes(1)
    expect(mocks.releaseWindowItem).toHaveBeenCalledWith('win-sec-1')

    resolveRelease?.(true)
    await vi.waitFor(() => {
      expect(moveCurrentWindowBackToMainWindow()).toBe(true)
    })
    expect(mocks.releaseWindowItem).toHaveBeenCalledTimes(2)
  })

  it('guards all 3 command handlers against floating focus, open modal, and visible overlay without calling claim', () => {
    const claim = vi.fn<(actionId: KeybindingActionId, run: () => void) => boolean>(
      (_actionId, run) => {
        run()
        return true
      }
    )

    // Floating workspace focused blocks all 3.
    setWindowIdentity('win-sec-2', 'project')
    const floatingHandlers = new Map(
      createWindowMoveCommandHandlers(claim, {
        activeView: 'terminal',
        activeWorktreeId: WORKTREE_ID,
        floatingWorkspaceFocused: true
      })
    )
    expect(floatingHandlers.get('window.moveWorkspaceToNewWindow')?.()).toBe(false)
    expect(floatingHandlers.get('window.moveTabToNewWindow')?.()).toBe(false)
    expect(floatingHandlers.get('window.moveBackToMainWindow')?.()).toBe(false)
    expect(claim).not.toHaveBeenCalled()

    // Open activeModal blocks all 3.
    useAppStore.setState({ activeModal: 'settings' })
    const modalHandlers = new Map(
      createWindowMoveCommandHandlers(claim, {
        activeView: 'terminal',
        activeWorktreeId: WORKTREE_ID,
        floatingWorkspaceFocused: false
      })
    )
    expect(modalHandlers.get('window.moveWorkspaceToNewWindow')?.()).toBe(false)
    expect(modalHandlers.get('window.moveTabToNewWindow')?.()).toBe(false)
    expect(modalHandlers.get('window.moveBackToMainWindow')?.()).toBe(false)
    expect(claim).not.toHaveBeenCalled()

    // Visible dialog overlay blocks all 3.
    useAppStore.setState({ activeModal: 'none' })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.getClientRects = () =>
      Object.assign([new DOMRect(0, 0, 100, 100)], { item: () => new DOMRect(0, 0, 100, 100) })
    document.body.appendChild(dialog)
    const overlayHandlers = new Map(
      createWindowMoveCommandHandlers(claim, {
        activeView: 'terminal',
        activeWorktreeId: WORKTREE_ID,
        floatingWorkspaceFocused: false
      })
    )
    expect(overlayHandlers.get('window.moveWorkspaceToNewWindow')?.()).toBe(false)
    expect(overlayHandlers.get('window.moveTabToNewWindow')?.()).toBe(false)
    expect(overlayHandlers.get('window.moveBackToMainWindow')?.()).toBe(false)
    expect(claim).not.toHaveBeenCalled()

    // Clearing overlay allows eligible actions to claim and run.
    dialog.remove()
    const okHandlers = new Map(
      createWindowMoveCommandHandlers(claim, {
        activeView: 'terminal',
        activeWorktreeId: WORKTREE_ID,
        floatingWorkspaceFocused: false
      })
    )
    expect(okHandlers.get('window.moveWorkspaceToNewWindow')?.()).toBe(true)
    expect(okHandlers.get('window.moveTabToNewWindow')?.()).toBe(true)
    expect(okHandlers.get('window.moveBackToMainWindow')?.()).toBe(true)
    expect(claim).toHaveBeenCalledTimes(3)
  })

  it('blocks workspace and move-back pre-claim guards while a move is already pending', async () => {
    let resolveMove: ((result: ClaimResult) => void) | undefined
    mocks.claimWindowItem.mockImplementationOnce(
      () =>
        new Promise<ClaimResult>((resolve) => {
          resolveMove = resolve
        })
    )
    let resolveRelease: ((ok: boolean) => void) | undefined
    mocks.releaseWindowItem.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRelease = resolve
        })
    )

    setWindowIdentity('win-sec-3', 'workspace')
    const claim = vi.fn<(actionId: KeybindingActionId, run: () => void) => boolean>(
      (_actionId, run) => {
        run()
        return true
      }
    )
    const handlers = new Map(
      createWindowMoveCommandHandlers(claim, {
        activeView: 'terminal',
        activeWorktreeId: WORKTREE_ID,
        floatingWorkspaceFocused: false
      })
    )

    expect(moveActiveWorkspaceToNewWindow()).toBe(true)
    expect(canMoveActiveWorkspaceToNewWindow()).toBe(false)
    expect(handlers.get('window.moveWorkspaceToNewWindow')?.()).toBe(false)
    expect(claim).not.toHaveBeenCalled()

    expect(moveCurrentWindowBackToMainWindow()).toBe(true)
    expect(canMoveCurrentWindowBackToMainWindow()).toBe(false)
    expect(handlers.get('window.moveBackToMainWindow')?.()).toBe(false)
    expect(claim).not.toHaveBeenCalled()

    resolveMove?.({ ok: true, windowKey: 'win-next' })
    resolveRelease?.(true)
    await vi.waitFor(() => {
      expect(canMoveActiveWorkspaceToNewWindow()).toBe(true)
      expect(canMoveCurrentWindowBackToMainWindow()).toBe(true)
    })
  })

  it('flags shared chords between workspace/back and tab window move definitions as overlapping', () => {
    const moveWorkspaceDef = KEYBINDING_DEFINITIONS.find(
      (entry) => entry.id === 'window.moveWorkspaceToNewWindow'
    )
    const moveTabDef = KEYBINDING_DEFINITIONS.find(
      (entry) => entry.id === 'window.moveTabToNewWindow'
    )
    const moveBackDef = KEYBINDING_DEFINITIONS.find(
      (entry) => entry.id === 'window.moveBackToMainWindow'
    )
    expect(moveWorkspaceDef).toBeDefined()
    expect(moveTabDef).toBeDefined()
    expect(moveBackDef).toBeDefined()
    if (!moveWorkspaceDef || !moveTabDef || !moveBackDef) {
      return
    }

    const platforms: readonly NodeJS.Platform[] = ['darwin', 'linux', 'win32']
    for (const platform of platforms) {
      expect(
        bindingsOverlap(moveWorkspaceDef, 'Mod+Shift+M', moveTabDef, 'Mod+Shift+M', platform)
      ).toBe(true)
      expect(bindingsOverlap(moveBackDef, 'Mod+Shift+M', moveTabDef, 'Mod+Shift+M', platform)).toBe(
        true
      )
      expect(
        bindingsOverlap(moveWorkspaceDef, 'Mod+Shift+M', moveBackDef, 'Mod+Shift+M', platform)
      ).toBe(true)
    }
  })

  it('resolves localized keybinding titles through the shared menu.move* catalog keys', async () => {
    const previousLanguage = i18n.language
    i18n.addResourceBundle(
      'ja',
      'translation',
      {
        menu: {
          moveWorkspaceToNewWindow: 'ワークスペースを新規ウィンドウへ移動',
          moveTabToNewWindow: 'タブを新規ウィンドウへ移動',
          moveBackToMainWindow: 'メインウィンドウに戻す'
        }
      },
      true,
      true
    )
    try {
      await i18n.changeLanguage('ja')
      expect(
        localizedKeybindingTitle({
          id: 'window.moveWorkspaceToNewWindow',
          title: 'Move Workspace to New Window'
        })
      ).toBe('ワークスペースを新規ウィンドウへ移動')
      expect(
        localizedKeybindingTitle({
          id: 'window.moveTabToNewWindow',
          title: 'Move Tab to New Window'
        })
      ).toBe('タブを新規ウィンドウへ移動')
      expect(
        localizedKeybindingTitle({
          id: 'window.moveBackToMainWindow',
          title: 'Move Back to Main Window'
        })
      ).toBe('メインウィンドウに戻す')
    } finally {
      await i18n.changeLanguage(previousLanguage)
      i18n.removeResourceBundle('ja', 'translation')
    }
  })
})
