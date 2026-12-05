// Multi-window bot pop-out B6 (§9.4) main-process perf contracts:
// - zero layout frames reaching windows that do not hold the bot (home, popped-out side chat, 10 workers)
// - zero group re-projections on streaming chat ticks
// - atomic 1 + 10 workspace batch transfer (1 quiesce, 1 ownership broadcast, 1 layout publish) on pop-out and move-back
// - O(1) bot window title status updates with zero writes to main or unrelated windows
import { describe, expect, it, vi } from 'vitest'

vi.mock(
  '../../../shared/workspace-layout/client-views/workspace-layout-group-projection',
  async (load) => {
    const actual = await load<{ projectLayoutGroups: typeof projectLayoutGroups }>()
    return { ...actual, projectLayoutGroups: vi.fn(actual.projectLayoutGroups) }
  }
)

import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type BotWindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  type WorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { projectLayoutGroups } from '../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { FolderLineageRecordOf } from '../../../shared/worktree/lineage/folder-lineage-parents'
import type { Worktree } from '../../../shared/worktree/types'
import {
  WindowLayoutSubscriptionPool,
  type LayoutListener
} from '../../runtime/terminal/surface/window-layout-subscription-pool'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import type { WindowOwnershipPorts } from '../../runtime/window-ownership/window-ownership-ports'
import { WindowTitleStatusCoordinator } from '../window-title-status'

function makeLayout(worktreeId: string): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: `group-${worktreeId}`, tabIds: [] }],
    tabs: [],
    editorFiles: [],
    browserTabs: []
  }
}

function makeWorktreeRow(id: string, repoId: string, path: string): Worktree {
  return {
    id,
    repoId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    path,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

describe('multi-window bot pop-out main-process performance contracts (B6 §9.4)', () => {
  it('routes bot home, popped-out side chat, and 10-worker frames exclusively to their owning windows', async () => {
    const botHomeKey: WorkspaceKey = folderWorkspaceKey('fw-bot-perf')
    const botHomeId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHomeKey)
    const workerKeys = Array.from({ length: 10 }, (_, i) => `repo-bot::/work/worker-${i + 1}`)
    const workerKeySet = new Set(workerKeys)
    const otherProjKey = 'repo-other-proj::/work/other-proj'
    const otherWsKey = 'repo-other-ws::/work/other-ws'
    const hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
    const chatTab = (id: string, sessionId: string) => ({
      id,
      kind: 'agent-session' as const,
      entityId: sessionId,
      executionHostId: hostId,
      createdAt: 1,
      customTitle: null,
      color: null,
      agentSessionAgent: 'claude' as const
    })
    const homeLayout: PublishedWorkspaceLayout = {
      worktreeId: botHomeKey,
      groups: [
        { id: 'g-home', tabIds: ['tab-home-chat'] },
        { id: 'g-side', tabIds: ['tab-side-chat'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g-home' },
        second: { type: 'leaf', groupId: 'g-side' }
      },
      tabs: [chatTab('tab-home-chat', 'sess-home'), chatTab('tab-side-chat', 'sess-side')],
      editorFiles: [],
      browserTabs: []
    }
    const homeWorkspaceLayout: WorkspaceLayout = {
      worktreeId: botHomeKey,
      groups: [
        { id: 'g-home', tabOrder: ['tab-home-chat'] },
        { id: 'g-side', tabOrder: ['tab-side-chat'] }
      ],
      groupLayout: homeLayout.groupLayout,
      tabs: [chatTab('tab-home-chat', 'sess-home'), chatTab('tab-side-chat', 'sess-side')]
    }
    const layouts = new Map<string, PublishedWorkspaceLayout>([[botHomeKey, homeLayout]])
    for (const workerKey of workerKeys) {
      layouts.set(workerKey, makeLayout(workerKey))
    }

    const rows: Worktree[] = [
      makeWorktreeRow(botHomeKey, 'folder-group:bots', '/bots/bot-perf'),
      ...workerKeys.map((id) => makeWorktreeRow(id, 'repo-bot', id.split('::')[1]!)),
      makeWorktreeRow(otherProjKey, 'repo-other-proj', '/work/other-proj'),
      makeWorktreeRow(otherWsKey, 'repo-other-ws', '/work/other-ws')
    ]
    const folderRecordOf: FolderLineageRecordOf<Worktree> = (row) =>
      workerKeySet.has(row.id) ? { parentWorkspaceKey: botHomeKey } : null

    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    const service = new WindowOwnershipService({
      windows: {
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: (req) => {
          liveWindows.add(req.windowKey)
          return true
        },
        waitUntilReady: async (key) => liveWindows.has(key),
        destroyWindow: (key) => liveWindows.delete(key),
        closeWindow: (key) => liveWindows.delete(key),
        focusWindow: () => true,
        requestRelease: async (_windowKey, request) => ({
          transferId: request.transferId,
          heldInput: {}
        }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...liveWindows]
      },
      ptys: {
        movePtyToWindow: () => true,
        bindPtyToWindow: () => {},
        clearPtyHolder: () => {}
      },
      layout: {
        publishOwnerChange: () => {},
        readWorkspace: (ws) => (ws === botHomeId ? homeWorkspaceLayout : undefined),
        hasLayoutPartition: () => true,
        applyInCommit: async (_ws, _command, commit) => {
          const committed = commit({ groupId: 'g-side' }, homeWorkspaceLayout)
          return committed
            ? { ok: true, result: { groupId: 'g-side' } }
            : { ok: false, code: 'group_set_changed' }
        }
      },
      persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
      catalog: {
        getMembershipInput: () => ({ rows, folderRecordOf }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([
            projectIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-other-proj')
          ]),
          existingFolderWorkspaces: new Set([botHomeId]),
          existingBotIdsByHome: new Map([[botHomeId, 'bot-perf']])
        }),
        hasProject: (_hostId, repoId) => repoId === 'repo-other-proj',
        hasBot: (_hostId, homeWorkspaceKey, botId) =>
          homeWorkspaceKey === botHomeKey && botId === 'bot-perf',
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    })

    const botPopped = await service.claim(
      {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: botHomeKey,
        botId: 'bot-perf'
      },
      'new-window',
      { cause: 'user', select: true }
    )
    const tabPopped = await service.claim(
      {
        kind: 'group',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: botHomeKey,
        groupId: 'g-side'
      },
      'new-window',
      { cause: 'user', select: true }
    )
    const projPopped = await service.claim(
      { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-other-proj' },
      'new-window',
      { cause: 'user', select: true }
    )
    const wsPopped = await service.claim(
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: otherWsKey },
      'new-window',
      { cause: 'user', select: true }
    )
    if (!botPopped.ok || !tabPopped.ok || !projPopped.ok || !wsPopped.ok) {
      throw new Error('Expected all ownership claims to succeed')
    }
    const botWin = botPopped.windowKey
    const tabWin = tabPopped.windowKey
    const projWin = projPopped.windowKey
    const wsWin = wsPopped.windowKey

    const pool = new WindowLayoutSubscriptionPool({
      epoch: 'epoch-bot',
      getShownLayout: (key) => layouts.get(key),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      logFailure: () => {}
    })
    const baseListeners = new Set<LayoutListener>()
    const received = new Map<string, number>()
    const windows = [MAIN_WINDOW_KEY, botWin, tabWin, projWin, wsWin] as const
    const unsubs: (() => void)[] = []

    for (const windowKey of windows) {
      received.set(windowKey, 0)
      const sub = pool.subscribe(
        {
          windowKey,
          shareOf: (key) =>
            service.shareOf(windowKey, workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key)),
          onEvent: () => received.set(windowKey, received.get(windowKey)! + 1)
        },
        (listener) => {
          baseListeners.add(listener)
          return {
            snapshot: [...layouts.entries()].map(([key, layout]) => ({ key, layout })),
            seq: 1,
            epoch: 'epoch-bot',
            unsubscribe: () => {
              baseListeners.delete(listener)
            }
          }
        }
      )
      unsubs.push(sub.unsubscribe)
    }
    vi.mocked(projectLayoutGroups).mockClear()

    // 50 streaming/record ticks on Home Chat (botWin) + 50 on popped-out side chat (tabWin).
    for (let seq = 2; seq <= 101; seq += 1) {
      const tabId = seq % 2 === 0 ? 'tab-home-chat' : 'tab-side-chat'
      const frame: WorkspaceLayoutStreamEvent = {
        type: 'records',
        epoch: 'epoch-bot',
        seq,
        workspaces: [
          {
            key: botHomeKey,
            change: 'records',
            paneTrees: {
              set: [
                {
                  tabId,
                  root: { type: 'leaf', leafId: `${tabId}-leaf` },
                  panes: [{ leafId: `${tabId}-leaf`, liveTitle: `stream-${seq}` }]
                }
              ]
            },
            bindings: { set: [] }
          }
        ]
      }
      for (const listener of baseListeners) {
        listener(frame)
      }
    }

    // 50 layout frames spread across the bot's 10 workers (5 each): only botWin receives them.
    let seq = 102
    for (let round = 0; round < 5; round += 1) {
      for (const workerKey of workerKeys) {
        const next = makeLayout(workerKey)
        layouts.set(workerKey, next)
        const frame: WorkspaceLayoutStreamEvent = {
          type: 'workspace',
          key: workerKey,
          layout: next,
          seq
        }
        seq += 1
        for (const listener of baseListeners) {
          listener(frame)
        }
      }
    }

    expect(projectLayoutGroups).not.toHaveBeenCalled()
    expect(received.get(botWin)).toBe(100)
    expect(received.get(tabWin)).toBe(50)
    expect(received.get(MAIN_WINDOW_KEY)).toBe(0)
    expect(received.get(projWin)).toBe(0)
    expect(received.get(wsWin)).toBe(0)

    for (const unsubscribe of unsubs) {
      unsubscribe()
    }
    expect(pool.size).toBe(0)
  })

  it('transfers a bot with 10 workers in one atomic batch on pop-out and move-back', async () => {
    const botHomeKey: WorkspaceKey = folderWorkspaceKey('fw-bot-batch')
    const botHomeId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHomeKey)
    const workerKeys = Array.from({ length: 10 }, (_, i) => `repo-w::/work/bot-w-${i + 1}`)
    const workerKeySet = new Set(workerKeys)
    const workerIds = workerKeys.map((key) => workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key))
    const rows: Worktree[] = [
      makeWorktreeRow(botHomeKey, 'folder-group:bots', '/bots/bot-batch'),
      ...workerKeys.map((id) => makeWorktreeRow(id, 'repo-w', id.split('::')[1]!))
    ]
    const folderRecordOf: FolderLineageRecordOf<Worktree> = (row) =>
      workerKeySet.has(row.id) ? { parentWorkspaceKey: botHomeKey } : null

    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    const holders = new Map<string, string>()
    let broadcasts = 0
    let layoutPublishes = 0
    let quiesceRequests = 0
    let movedBatchSizes: number[] = []

    const ports: WindowOwnershipPorts = {
      windows: {
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: (req) => {
          liveWindows.add(req.windowKey)
          return true
        },
        waitUntilReady: async (key) => liveWindows.has(key),
        destroyWindow: (key) => liveWindows.delete(key),
        closeWindow: (key) => liveWindows.delete(key),
        focusWindow: () => true,
        requestRelease: async (_windowKey, request) => {
          quiesceRequests += 1
          return { transferId: request.transferId, heldInput: {} }
        },
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {
          broadcasts += 1
        },
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...liveWindows]
      },
      ptys: {
        movePtyToWindow: (ptyId, to) => {
          holders.set(ptyId, to)
          return true
        },
        bindPtyToWindow: (ptyId, to) => {
          holders.set(ptyId, to)
        },
        clearPtyHolder: (ptyId) => {
          holders.delete(ptyId)
        }
      },
      layout: {
        publishOwnerChange: (workspaces: readonly WorkspaceIdentity[]) => {
          layoutPublishes += 1
          movedBatchSizes.push(workspaces.length)
        }
      },
      persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
      catalog: {
        getMembershipInput: () => ({ rows, folderRecordOf }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set(),
          existingFolderWorkspaces: new Set([botHomeId]),
          existingBotIdsByHome: new Map([[botHomeId, 'bot-batch']])
        }),
        hasProject: () => false,
        hasBot: (_hostId, homeWorkspaceKey, botId) =>
          homeWorkspaceKey === botHomeKey && botId === 'bot-batch',
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    }

    const service = new WindowOwnershipService(ports)
    for (let i = 0; i < workerIds.length; i += 1) {
      service.bindPty(`pty-worker-${i + 1}`, workerIds[i]!)
    }

    const claim: BotWindowClaim = {
      kind: 'bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: botHomeKey,
      botId: 'bot-batch'
    }
    const popped = await service.claim(claim, 'new-window', { cause: 'user', select: true })
    expect(popped.ok).toBe(true)
    if (!popped.ok) {
      throw new Error(`Expected bot claim to succeed, got ${popped.code}`)
    }
    const botWindowKey = popped.windowKey

    expect(broadcasts).toBe(1)
    expect(layoutPublishes).toBe(1)
    expect(quiesceRequests).toBe(1)
    expect(movedBatchSizes).toEqual([11])
    expect(service.ownerOf(botHomeId)).toBe(botWindowKey)
    for (let i = 0; i < workerIds.length; i += 1) {
      expect(service.ownerOf(workerIds[i]!)).toBe(botWindowKey)
      expect(holders.get(`pty-worker-${i + 1}`)).toBe(botWindowKey)
    }

    broadcasts = 0
    layoutPublishes = 0
    quiesceRequests = 0
    movedBatchSizes = []

    await service.release(botWindowKey)
    expect(broadcasts).toBe(1)
    expect(layoutPublishes).toBe(1)
    expect(quiesceRequests).toBe(1)
    expect(movedBatchSizes).toEqual([11])
    expect(service.ownerOf(botHomeId)).toBe(MAIN_WINDOW_KEY)
    for (let i = 0; i < workerIds.length; i += 1) {
      expect(service.ownerOf(workerIds[i]!)).toBe(MAIN_WINDOW_KEY)
      expect(holders.get(`pty-worker-${i + 1}`)).toBe(MAIN_WINDOW_KEY)
    }
  })

  it('writes only the bot window title on repeated chat/needs-you status transitions', () => {
    const botHomeId = workspaceIdentityOf(
      LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceKey('fw-bot-title')
    )
    const mainWsId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/main')
    const owners = new Map([
      [mainWsId, MAIN_WINDOW_KEY],
      [botHomeId, 'bot-win']
    ])

    let baseTitleReads = 0
    const titleWrites = new Map<string, number>()
    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => owners.get(ws) ?? MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, 'bot-win', 'other-win'],
      getBaseTitle: (windowKey) => {
        baseTitleReads += 1
        return `Title-${windowKey}`
      },
      setWindowTitle: (windowKey) => {
        titleWrites.set(windowKey, (titleWrites.get(windowKey) ?? 0) + 1)
      }
    })

    for (let i = 0; i < 50; i += 1) {
      coordinator.recordPaneStatus(
        'bot-chat-home',
        botHomeId,
        i % 2 === 0 ? 'working' : 'attention'
      )
    }

    expect(baseTitleReads).toBe(1)
    expect(titleWrites.get('bot-win')).toBe(50)
    expect(titleWrites.get(MAIN_WINDOW_KEY) ?? 0).toBe(0)
    expect(titleWrites.get('other-win') ?? 0).toBe(0)
  })
})
