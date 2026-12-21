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
import type * as BotHosts from '@/lib/bot-hosts'

const callBotRpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHosts>()
  return { ...actual, callBotRpc }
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

  it('reveals a bot Home in the left sidebar only when revealInSidebar is true', () => {
    publishBots([makeTestBot({ folderWorkspaceId: FOLDER })])
    useAppStore.setState({ sidebarOpen: false, sidebarBody: 'agents' })

    const capture = captureRevealEvents()
    try {
      expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })
      expect(capture.events).toHaveLength(0)
      expect(useAppStore.getState().sidebarOpen).toBe(false)

      expect(openFolder(true)).toEqual({ requestId: 'request-1', ok: true })
      expect(capture.events).toHaveLength(1)
      expect(useAppStore.getState().sidebarOpen).toBe(true)
      expect(useAppStore.getState().sidebarBody).toBe('workspaces')
    } finally {
      capture.stop()
    }
  })
})

describe('revealWorkspaceInSidebar', () => {
  beforeEach(seedVisitedWorktrees)

  it('opens the sidebar and dispatches the reveal event when the target is already active', () => {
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
      expect(capture.events).toHaveLength(1)
    } finally {
      capture.stop()
    }
  })

  it('queues a highlighted pending reveal when the target workspace is not active yet', () => {
    useAppStore.setState({ sidebarOpen: false, sidebarBody: 'agents' })
    const capture = captureRevealEvents()
    try {
      expect(
        revealWorkspaceInSidebar({
          kind: 'reveal-sidebar',
          requestId: 'reveal-2',
          workspaceId: WORKTREE_A
        })
      ).toEqual({ requestId: 'reveal-2', ok: true })
      expect(useAppStore.getState().sidebarOpen).toBe(true)
      expect(useAppStore.getState().sidebarBody).toBe('workspaces')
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

  it('opens a bot Home and jumps directly to the requested item number, optionally revealing in sidebar', async () => {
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

    const capture = captureRevealEvents()
    try {
      const reply = await openBotItemFromPlugin({
        kind: 'open-bot-item',
        requestId: 'item-1',
        workspaceId: folderWorkspaceKey(FOLDER),
        itemNumber: 29,
        revealInSidebar: true
      })
      expect(reply).toEqual({ requestId: 'item-1', ok: true })
      expect(callBotRpc).toHaveBeenCalledWith(bot, 'bots.items.owner.show', {
        item: '29',
        newest: true
      })
      expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
      expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
      expect(useAppStore.getState().rightSidebarOpen).toBe(true)
      expect(hasPendingBotItemOpenRequest(bot)).toBe(true)
      expect(useAppStore.getState().sidebarOpen).toBe(true)
      expect(capture.events).toHaveLength(1)
    } finally {
      capture.stop()
    }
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
    expect(callBotRpc).toHaveBeenCalledWith(bot, 'bots.items.owner.show', {
      item: 'item-uid-29',
      newest: true
    })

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
