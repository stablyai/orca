// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { hasPendingBotItemOpenRequest } from '@/components/bots/items/bot-item-open'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { PLUGIN_VIEW_REROUTE_WORKSPACE_CODE } from '../../../../../shared/plugins/view/plugin-view-protocol'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as WindowOwnershipClient from '@/lib/workspace/ownership/window-ownership-client'

const callBotRpc = vi.hoisted(() => vi.fn())
const isWorkspaceOwnedByThisWindow = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHosts>()
  return { ...actual, callBotRpc }
})
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowOwnershipClient>()
  return { ...actual, isWorkspaceOwnedByThisWindow }
})

import {
  openBotItemFromPlugin,
  openFolderWorkspace,
  revealWorkspaceInSidebar
} from './plugin-view-host-actions'

const REPO = 'repo-1'
const WORKTREE_A = `${REPO}::/work/a`
const WORKTREE_B = `${REPO}::/work/b`
const FOLDER = 'folder-f'

function seedVisitedWorktrees(): void {
  callBotRpc.mockReset()
  isWorkspaceOwnedByThisWindow.mockReset().mockReturnValue(true)
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'terminal',
    sidebarOpen: true,
    sidebarBody: 'workspaces',
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({ id: WORKTREE_A, repoId: REPO, path: '/work/a' }),
        makeWorktree({ id: WORKTREE_B, repoId: REPO, path: '/work/b' })
      ]
    },
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER, folderPath: '/work/f' })]
  })
  for (const worktreeId of [WORKTREE_A, WORKTREE_B]) {
    useAppStore.getState().setActiveWorktree(worktreeId)
    useAppStore.getState().recordWorktreeVisit(worktreeId)
  }
}

function openFolder(revealInSidebar?: boolean) {
  return openFolderWorkspace({
    kind: 'open-folder-workspace',
    requestId: 'request-1',
    folderWorkspaceId: FOLDER,
    ...(revealInSidebar === undefined ? {} : { revealInSidebar })
  })
}

function captureRevealEvents(): { events: Event[]; stop: () => void } {
  const events: Event[] = []
  const listener = (event: Event): void => {
    events.push(event)
  }
  window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, listener)
  return {
    events,
    stop: () =>
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, listener)
  }
}

describe('openFolderWorkspace', () => {
  beforeEach(seedVisitedWorktrees)
  afterEach(() => publishBots([]))

  it('records the folder in back/forward history so Back returns to the previous workspace', () => {
    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.worktreeNavHistory.at(-1)).toBe(folderWorkspaceKey(FOLDER))

    opened.goBackWorktree()

    const back = useAppStore.getState()
    expect(back.activeWorktreeId).toBe(WORKTREE_B)
    expect(back.worktreeNavHistory[back.worktreeNavHistoryIndex]).toBe(WORKTREE_B)
  })

  it('fails the call when the folder path is blocked', async () => {
    const previousApi = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        folderWorkspaces: {
          getPathStatus: async () => ({ path: '/work/f', exists: false, reason: 'missing' })
        }
      }
    })
    try {
      await useAppStore
        .getState()
        .fetchFolderWorkspacePathStatus(
          { scope: 'folder-workspace', folderWorkspaceId: FOLDER },
          { runtimeEnvironmentId: null }
        )

      expect(openFolder()).toMatchObject({
        requestId: 'request-1',
        ok: false,
        code: 'action_failed'
      })
      expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })

  it("opens a bot's empty Home as the bot's page, without seeding a terminal", () => {
    publishBots([makeTestBot({ folderWorkspaceId: FOLDER })])

    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.unifiedTabsByWorktree[folderWorkspaceKey(FOLDER)] ?? []).toHaveLength(0)
  })

  it('retains a highlighted pending reveal when revealing a bot Home from a closed sidebar', () => {
    const bot = makeTestBot({ folderWorkspaceId: FOLDER })
    publishBots([bot])
    useAppStore.setState({ sidebarOpen: false, sidebarBody: 'agents' })

    const capture = captureRevealEvents()
    try {
      expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })
      expect(capture.events).toHaveLength(0)
      expect(useAppStore.getState().sidebarOpen).toBe(false)
      expect(useAppStore.getState().pendingRevealWorktree).toBeNull()

      expect(openFolder(true)).toEqual({ requestId: 'request-1', ok: true })
      expect(capture.events).toHaveLength(0)
      expect(useAppStore.getState().sidebarOpen).toBe(true)
      expect(useAppStore.getState().sidebarBody).toBe('workspaces')
      expect(useAppStore.getState().pendingRevealWorktree).toMatchObject({
        worktreeId: folderWorkspaceKey(FOLDER),
        executionHostId: bot.hostId,
        highlight: true
      })

      // Once the sidebar is already open on the workspaces body, dispatches immediately.
      expect(openFolder(true)).toEqual({ requestId: 'request-1', ok: true })
      expect(capture.events).toHaveLength(1)
    } finally {
      capture.stop()
    }
  })
})

describe('revealWorkspaceInSidebar', () => {
  beforeEach(seedVisitedWorktrees)

  it('queues a highlighted pending reveal when the sidebar was closed, and dispatches immediately when open', () => {
    useAppStore.setState({ sidebarOpen: false, sidebarBody: 'agents' })
    const capture = captureRevealEvents()
    try {
      expect(
        revealWorkspaceInSidebar({
          kind: 'reveal-sidebar',
          requestId: 'reveal-1',
          workspaceId: WORKTREE_B
        })
      ).toEqual({ requestId: 'reveal-1', ok: true })
      expect(useAppStore.getState().sidebarOpen).toBe(true)
      expect(useAppStore.getState().sidebarBody).toBe('workspaces')
      expect(capture.events).toHaveLength(0)
      expect(useAppStore.getState().pendingRevealWorktree).toMatchObject({
        worktreeId: WORKTREE_B,
        highlight: true
      })

      expect(
        revealWorkspaceInSidebar({
          kind: 'reveal-sidebar',
          requestId: 'reveal-1b',
          workspaceId: WORKTREE_B
        })
      ).toEqual({ requestId: 'reveal-1b', ok: true })
      expect(capture.events).toHaveLength(1)
    } finally {
      capture.stop()
    }
  })

  it('fails with workspace_not_found instead of revealing an unrelated active workspace', () => {
    useAppStore.setState({ sidebarOpen: false })
    const capture = captureRevealEvents()
    try {
      expect(
        revealWorkspaceInSidebar({
          kind: 'reveal-sidebar',
          requestId: 'reveal-missing',
          workspaceId: 'repo-1::/work/does-not-exist'
        })
      ).toMatchObject({
        requestId: 'reveal-missing',
        ok: false,
        code: 'workspace_not_found'
      })
      expect(useAppStore.getState().sidebarOpen).toBe(false)
      expect(useAppStore.getState().pendingRevealWorktree).toBeNull()
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  })

  it('queues a highlighted pending reveal when the target workspace is not active yet', () => {
    useAppStore.setState({ sidebarOpen: true, sidebarBody: 'workspaces' })
    const capture = captureRevealEvents()
    try {
      expect(
        revealWorkspaceInSidebar({
          kind: 'reveal-sidebar',
          requestId: 'reveal-2',
          workspaceId: WORKTREE_A
        })
      ).toEqual({ requestId: 'reveal-2', ok: true })
      expect(capture.events).toHaveLength(0)
      expect(useAppStore.getState().pendingRevealWorktree).toMatchObject({
        worktreeId: WORKTREE_A,
        highlight: true
      })
    } finally {
      capture.stop()
    }
  })
})

describe('openBotItemFromPlugin', () => {
  beforeEach(seedVisitedWorktrees)
  afterEach(() => publishBots([]))

  it('scopes bots.items.owner.show to botId, opens the item, and queues sidebar reveal when sidebar was closed', async () => {
    const bot = makeTestBot({ id: 'bot-29', folderWorkspaceId: FOLDER })
    publishBots([bot])
    useAppStore.setState({ sidebarOpen: false, rightSidebarOpen: false })
    callBotRpc.mockResolvedValue({
      item: {
        uid: 'item-uid-29',
        number: 29,
        title: 'Pending approval',
        owner: { botId: bot.id }
      }
    })

    const reply = await openBotItemFromPlugin({
      kind: 'open-bot-item',
      requestId: 'item-1',
      workspaceId: folderWorkspaceKey(FOLDER),
      itemNumber: 29,
      revealInSidebar: true
    })
    expect(reply).toEqual({ requestId: 'item-1', ok: true })
    expect(callBotRpc).toHaveBeenCalledWith(
      bot,
      'bots.items.owner.show',
      { botId: bot.id, item: '29', newest: true },
      undefined
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(hasPendingBotItemOpenRequest(bot)).toBe(true)
    expect(useAppStore.getState().sidebarOpen).toBe(true)
    expect(useAppStore.getState().pendingRevealWorktree).toMatchObject({
      worktreeId: folderWorkspaceKey(FOLDER),
      executionHostId: bot.hostId,
      highlight: true
    })
  })

  it('rejects items owned by a different bot on the same host without opening that bot', async () => {
    const botA = makeTestBot({ id: 'bot-a', folderWorkspaceId: FOLDER })
    const botB = makeTestBot({ id: 'bot-b', folderWorkspaceId: 'folder-b' })
    publishBots([botA, botB])
    callBotRpc.mockResolvedValue({
      item: {
        uid: 'item-uid-b',
        number: 7,
        title: 'Other bot item',
        owner: { botId: botB.id }
      }
    })

    const reply = await openBotItemFromPlugin({
      kind: 'open-bot-item',
      requestId: 'item-cross-bot',
      botId: botA.id,
      itemNumber: 7
    })
    expect(reply).toMatchObject({
      requestId: 'item-cross-bot',
      ok: false,
      code: 'item_not_found'
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
  })

  it('returns reroute_workspace when the bot is owned by another window without mutating main sidebar', async () => {
    const bot = makeTestBot({ id: 'bot-29', folderWorkspaceId: FOLDER })
    publishBots([bot])
    isWorkspaceOwnedByThisWindow.mockReturnValue(false)
    useAppStore.setState({ sidebarOpen: false })

    const reply = await openBotItemFromPlugin({
      kind: 'open-bot-item',
      requestId: 'item-reroute',
      botId: bot.id,
      itemNumber: 29,
      revealInSidebar: true
    })
    expect(reply).toEqual({
      requestId: 'item-reroute',
      ok: false,
      code: PLUGIN_VIEW_REROUTE_WORKSPACE_CODE,
      message: 'This bot is owned by another window.',
      reroute: { workspaceId: folderWorkspaceKey(FOLDER), hostId: bot.hostId }
    })
    expect(callBotRpc).not.toHaveBeenCalled()
    expect(useAppStore.getState().sidebarOpen).toBe(false)
  })

  it('stops before opening the bot or item when the caller aborts while lookup is in flight', async () => {
    const bot = makeTestBot({ id: 'bot-29', folderWorkspaceId: FOLDER })
    publishBots([bot])
    useAppStore.setState({ sidebarOpen: false, rightSidebarOpen: false })
    const controller = new AbortController()
    const lookup = Promise.withResolvers<{ item: { uid: string; owner: { botId: string } } }>()
    callBotRpc.mockReturnValueOnce(lookup.promise)

    const pending = openBotItemFromPlugin(
      {
        kind: 'open-bot-item',
        requestId: 'item-cancel',
        botId: bot.id,
        itemNumber: 29,
        revealInSidebar: true
      },
      controller.signal
    )
    controller.abort()
    lookup.resolve({ item: { uid: 'item-uid-29', owner: { botId: bot.id } } })

    expect(await pending).toMatchObject({
      requestId: 'item-cancel',
      ok: false,
      code: 'cancelled'
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(useAppStore.getState().sidebarOpen).toBe(false)
  })

  it('returns item_not_found when the item does not exist on the bot host', async () => {
    const bot = makeTestBot({ id: 'bot-29', folderWorkspaceId: FOLDER })
    publishBots([bot])
    callBotRpc.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'rpc-1',
        ok: false,
        error: { code: 'not_found', message: 'no such item' }
      })
    )

    const reply = await openBotItemFromPlugin({
      kind: 'open-bot-item',
      requestId: 'item-2',
      botId: bot.id,
      itemNumber: 999
    })
    expect(reply).toMatchObject({
      requestId: 'item-2',
      ok: false,
      code: 'item_not_found'
    })
  })

  it('opens a bot item by stable itemUid and maps unreachable host errors to action_unavailable', async () => {
    const bot = makeTestBot({ id: 'bot-29', folderWorkspaceId: FOLDER })
    publishBots([bot])
    callBotRpc.mockResolvedValueOnce({
      item: {
        uid: 'item-uid-29',
        number: 29,
        title: 'Pending approval',
        owner: { botId: bot.id }
      }
    })

    expect(
      await openBotItemFromPlugin({
        kind: 'open-bot-item',
        requestId: 'item-uid-1',
        botId: bot.id,
        itemUid: 'item-uid-29'
      })
    ).toEqual({ requestId: 'item-uid-1', ok: true })
    expect(callBotRpc).toHaveBeenCalledWith(
      bot,
      'bots.items.owner.show',
      { botId: bot.id, item: 'item-uid-29', newest: true },
      undefined
    )

    callBotRpc.mockRejectedValueOnce(new Error('host offline'))
    expect(
      await openBotItemFromPlugin({
        kind: 'open-bot-item',
        requestId: 'item-uid-2',
        botId: bot.id,
        itemUid: 'item-uid-29'
      })
    ).toMatchObject({
      requestId: 'item-uid-2',
      ok: false,
      code: 'action_unavailable'
    })
  })

  it('returns action_unavailable when bots are disabled', async () => {
    useAppStore.setState({
      settings: {
        ...(useAppStore.getState().settings ?? getDefaultSettings('/fixture-home')),
        botsEnabled: false
      }
    })

    const reply = await openBotItemFromPlugin({
      kind: 'open-bot-item',
      requestId: 'item-3',
      workspaceId: folderWorkspaceKey(FOLDER),
      itemNumber: 29
    })
    expect(reply).toMatchObject({
      requestId: 'item-3',
      ok: false,
      code: 'action_unavailable'
    })
  })
})
