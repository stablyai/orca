// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  getVisibleWorktreeShortcutTargets,
  setVisibleWorktreeShortcutTargets
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceLineage } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { BotWindowSidebarView } from './BotWindowSidebar'
import { computeBotWindowUnmountedRows } from './bot-window-shortcut-targets'
import type { CurrentWindowBotEntry } from './use-current-window-bot'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REMOTE_HOST: ExecutionHostId = 'runtime:ssh-offline-box'

function makeBot(id: string, name: string, folderWorkspaceId: string): Bot {
  return {
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: id,
    folderWorkspaceId,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeWorker(id: string, repoId: string): Worktree {
  return {
    id,
    repoId,
    hostId: HOST,
    instanceId: `inst-${id}`,
    path: `/work/${id}`,
    head: 'abc123',
    branch: `refs/heads/${id}`,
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

function makeBotWorkerLineage(worker: Worktree, home: FolderWorkspace): WorkspaceLineage {
  return {
    childWorkspaceKey: worktreeWorkspaceKey(worker.id),
    childInstanceId: worker.instanceId,
    parentWorkspaceKey: folderWorkspaceKey(home.id),
    origin: 'orchestration',
    capture: { source: 'orchestration-context', confidence: 'explicit' },
    createdAt: 1
  }
}

function makeClaim(botId: string, folderWorkspaceId: string, hostId = HOST): BotWindowClaim {
  return {
    kind: 'bot',
    hostId,
    homeWorkspaceKey: folderWorkspaceKey(folderWorkspaceId),
    botId
  }
}

const originalState = {
  repos: useAppStore.getState().repos,
  folderWorkspaces: useAppStore.getState().folderWorkspaces,
  worktreesByRepo: useAppStore.getState().worktreesByRepo,
  workspaceLineageByChildKey: useAppStore.getState().workspaceLineageByChildKey,
  botSidebarView: useAppStore.getState().botSidebarView
}

beforeEach(() => {
  const pending = (): Promise<never> => new Promise(() => {})
  Reflect.set(window, 'api', {
    runtime: { call: pending },
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing: false }),
      onChanged: () => () => {}
    }
  })
  // Reset bot host snapshot to a fresh pending local host before each test.
  setBotHostListing({ hosts: [], updateNeeded: [] })
  setBotHostListing({ hosts: [{ hostId: HOST, state: 'live' }], updateNeeded: [] })
})

afterEach(() => {
  cleanup()
  setVisibleWorktreeShortcutTargets(null)
  setBotHostListing({ hosts: [], updateNeeded: [] })
  setBotHostListing({ hosts: [{ hostId: HOST, state: 'live' }], updateNeeded: [] })
  useAppStore.setState(originalState)
  Reflect.deleteProperty(window, 'api')
  vi.restoreAllMocks()
})

describe('multi-bot window keyboard rows, worker shortcuts, and unresolved offline bots', () => {
  it('computes unmounted keyboard rows for every claimed bot and its workers in claim order', () => {
    const home1 = makeFolderWorkspace({ id: 'fw-bot-1', name: 'Bot One' })
    const home2 = makeFolderWorkspace({ id: 'fw-bot-2', name: 'Bot Two' })
    const worker1 = makeWorker('repo-a::/work/w1', 'repo-a')
    const worker2 = makeWorker('repo-a::/work/w2', 'repo-a')

    useAppStore.setState({
      repos: [],
      folderWorkspaces: [home1, home2],
      worktreesByRepo: { 'repo-a': [worker1, worker2] },
      workspaceLineageByChildKey: {
        [worktreeWorkspaceKey(worker1.id)]: makeBotWorkerLineage(worker1, home1),
        [worktreeWorkspaceKey(worker2.id)]: makeBotWorkerLineage(worker2, home2)
      },
      botSidebarView: { ...originalState.botSidebarView, hideSleepingWorkers: false }
    })

    const rows = computeBotWindowUnmountedRows(useAppStore.getState(), new Map(), [
      makeClaim('bot-1', home1.id),
      makeClaim('bot-2', home2.id)
    ])

    expect(
      rows.map((row) =>
        row.type === 'folder-workspace'
          ? row.folderWorkspace.id
          : row.type === 'item'
            ? row.worktree.id
            : row.type
      )
    ).toEqual(['fw-bot-1', worker1.id, 'fw-bot-2', worker2.id])
  })

  it('publishes homes and workers for all bots in a multi-bot window and shows known-offline claims as offline', () => {
    const bot1 = makeBot('bot-1', 'Alpha Bot', 'fw-bot-1')
    const bot2 = makeBot('bot-2', 'Beta Bot', 'fw-bot-2')
    const home1 = makeFolderWorkspace({ id: 'fw-bot-1', name: 'Alpha Bot' })
    const home2 = makeFolderWorkspace({ id: 'fw-bot-2', name: 'Beta Bot' })
    const worker1 = makeWorker('repo-a::/work/alpha-worker', 'repo-a')
    const worker2 = makeWorker('repo-a::/work/beta-worker', 'repo-a')

    setBotHostListing({
      hosts: [
        { hostId: HOST, state: 'live' },
        { hostId: REMOTE_HOST, state: 'offline' }
      ],
      updateNeeded: []
    })

    useAppStore.setState({
      repos: [],
      folderWorkspaces: [home1, home2],
      worktreesByRepo: { 'repo-a': [worker1, worker2] },
      workspaceLineageByChildKey: {
        [worktreeWorkspaceKey(worker1.id)]: makeBotWorkerLineage(worker1, home1),
        [worktreeWorkspaceKey(worker2.id)]: makeBotWorkerLineage(worker2, home2)
      },
      botSidebarView: { ...originalState.botSidebarView, hideSleepingWorkers: false }
    })

    const unresolvedClaim = makeClaim('bot-remote', 'fw-bot-remote', REMOTE_HOST)
    const entries: CurrentWindowBotEntry[] = [
      { claim: makeClaim('bot-1', home1.id), bot: bot1, home: home1 },
      { claim: makeClaim('bot-2', home2.id), bot: bot2, home: home2 },
      { claim: unresolvedClaim, bot: null, home: null }
    ]

    const { container } = render(
      <TooltipProvider>
        <BotWindowSidebarView
          bot={bot1}
          home={home1}
          claim={entries[0]!.claim}
          entries={entries}
          onOpenBot={() => {}}
        />
      </TooltipProvider>
    )

    // Both bots' homes AND their worker workspaces are published in claim order.
    expect(getVisibleWorktreeShortcutTargets()).toEqual([
      { id: folderWorkspaceKey(home1.id), executionHostId: HOST },
      { id: worker1.id, executionHostId: HOST },
      { id: folderWorkspaceKey(home2.id), executionHostId: HOST },
      { id: worker2.id, executionHostId: HOST }
    ])

    // Unresolved claimed bot on a known-offline host is rendered as offline instead of being dropped.
    const offlineRow = container.querySelector('[data-bot-window-unresolved-bot="bot-remote"]')
    expect(offlineRow).not.toBeNull()
    expect(offlineRow?.getAttribute('data-bot-window-offline')).toBe('true')
    expect(screen.getByText('Offline bot')).toBeTruthy()
    expect(screen.getByText('Disconnected')).toBeTruthy()
  })

  it('shows nothing while a bot list is still loading, then shows offline once the host is down or read without that bot', () => {
    const localLoadingClaim = makeClaim('bot-loading', 'fw-bot-loading', HOST)
    const remoteLoadingClaim = makeClaim('bot-remote-loading', 'fw-bot-remote', REMOTE_HOST)

    // Single-bot window while local host bot list is still pending: must NOT show a false offline row.
    const single = render(
      <TooltipProvider>
        <BotWindowSidebarView
          bot={null}
          home={null}
          claim={localLoadingClaim}
          entries={[{ claim: localLoadingClaim, bot: null, home: null }]}
          onOpenBot={() => {}}
        />
      </TooltipProvider>
    )
    expect(single.container.querySelector('[data-bot-window-unresolved-bot]')).toBeNull()
    expect(screen.queryByText('Offline bot')).toBeNull()

    // Once the local host finishes reading its bot list without that bot, the offline row appears.
    act(() => {
      publishBots([], { threadReplies: false, webhooks: undefined }, HOST)
    })
    expect(
      single.container.querySelector('[data-bot-window-unresolved-bot="bot-loading"]')
    ).not.toBeNull()
    single.unmount()

    // Multi-bot window with one resolved bot and one bot on a host that is still loading.
    setBotHostListing({
      hosts: [
        { hostId: HOST, state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    const bot1 = makeBot('bot-1', 'Alpha Bot', 'fw-bot-1')
    const home1 = makeFolderWorkspace({ id: 'fw-bot-1', name: 'Alpha Bot' })

    const multi = render(
      <TooltipProvider>
        <BotWindowSidebarView
          bot={bot1}
          home={home1}
          claim={makeClaim('bot-1', home1.id)}
          entries={[
            { claim: makeClaim('bot-1', home1.id), bot: bot1, home: home1 },
            { claim: remoteLoadingClaim, bot: null, home: null }
          ]}
          onOpenBot={() => {}}
        />
      </TooltipProvider>
    )
    expect(screen.getByText('Alpha Bot')).toBeTruthy()
    expect(multi.container.querySelector('[data-bot-window-unresolved-bot]')).toBeNull()

    // Once the remote host becomes known offline, the offline row appears.
    act(() => {
      setBotHostListing({
        hosts: [
          { hostId: HOST, state: 'live' },
          { hostId: REMOTE_HOST, state: 'offline' }
        ],
        updateNeeded: []
      })
    })
    expect(
      multi.container.querySelector('[data-bot-window-unresolved-bot="bot-remote-loading"]')
    ).not.toBeNull()
  })
})
