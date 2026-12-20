import { afterEach, expect, it } from 'vitest'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { emptyTerminalSessionProfile } from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ChatTabChange, ChatTabLayoutCommand } from './agent-session-tab-layout'
import {
  buildPartitionChatTabBatches,
  createRuntimeChatTabLayoutQueue,
  filterRestorableStartupChatTabChanges
} from './startup-chat-tab-batch'

const KEY = 'folder:folder-1'
const OPEN: ChatTabChange = { open: { sessionId: 'session-1', agent: 'claude', tabId: 'chat-1' } }

/** A store whose folder row is gone, after a load that proved which projects moved. */
function rowlessFolderStore() {
  return {
    getLoadValidRepoIds: () => new Set<string>(),
    getRepos: () => [],
    getRepo: () => undefined,
    getFolderWorkspace: () => undefined,
    getWorkspaceSession: () => JSON.parse(emptyTerminalSessionProfile()).workspaceSession
  }
}

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

it("restores a row-less moved folder's chat", async () => {
  const seeded = await seedRecordedWslMove({
    kind: 'folder',
    id: 'folder-1',
    displayName: 'notes',
    path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
    distro: 'Ubuntu'
  })
  cleanups.push(seeded.cleanup)

  const entries = filterRestorableStartupChatTabChanges(
    rowlessFolderStore(),
    new Map([[KEY, [OPEN]]])
  )

  expect(entries).toEqual([{ worktreeId: KEY, changes: [OPEN] }])
})

it('ignores a detached activeGroupId hidden by ownerPlacementVisibilityFor while honoring explicit placement', () => {
  const workspace = {
    worktreeId: KEY,
    groups: [
      { id: 'g-owner', tabOrder: ['t-owner'] },
      { id: 'g-detached', tabOrder: ['t-detached'] }
    ],
    tabs: []
  }
  const batches = buildPartitionChatTabBatches(
    [
      { worktreeId: KEY, change: OPEN },
      {
        worktreeId: KEY,
        change: {
          open: {
            sessionId: 'session-2',
            agent: 'claude',
            tabId: 'chat-2',
            placement: { groupId: 'g-detached' }
          }
        }
      }
    ],
    {
      hostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
      tryHostIdForWorktree: () => LOCAL_EXECUTION_HOST_ID,
      ownerPlacementVisibilityFor: () => ({
        tab: () => true,
        group: (groupId) => groupId === 'g-owner'
      })
    }
  )

  expect(batches).toHaveLength(1)
  const [implicitStep, explicitStep] = batches[0]!.steps
  const session = JSON.parse(emptyTerminalSessionProfile()).workspaceSession
  expect(implicitStep!.nextCommand(workspace, 'g-detached', session)).toEqual({
    type: 'openAgentSessionTab',
    workspace: KEY,
    sessionId: 'session-1',
    agent: 'claude',
    tabId: 'chat-1'
  })
  expect(explicitStep!.nextCommand(workspace, 'g-detached', session)).toEqual({
    type: 'openAgentSessionTab',
    workspace: KEY,
    sessionId: 'session-2',
    agent: 'claude',
    tabId: 'chat-2',
    groupId: 'g-detached'
  })
})

it('filters hidden activeGroupId for single-change implicit opens in createRuntimeChatTabLayoutQueue', async () => {
  const leafOwner = '11111111-1111-4111-8111-111111111111'
  const leafDetached = '22222222-2222-4222-8222-222222222222'
  const session = JSON.parse(emptyTerminalSessionProfile()).workspaceSession
  session.tabsByWorktree = {
    [KEY]: [
      {
        id: 't-owner',
        ptyId: 'pty-owner',
        worktreeId: KEY,
        title: 'Owner',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      },
      {
        id: 't-detached',
        ptyId: 'pty-detached',
        worktreeId: KEY,
        title: 'Detached',
        customTitle: null,
        color: null,
        sortOrder: 1,
        createdAt: 2
      }
    ]
  }
  session.terminalLayoutsByTabId = {
    't-owner': {
      root: { type: 'leaf', leafId: leafOwner },
      activeLeafId: leafOwner,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafOwner]: 'pty-owner' }
    },
    't-detached': {
      root: { type: 'leaf', leafId: leafDetached },
      activeLeafId: leafDetached,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafDetached]: 'pty-detached' }
    }
  }
  session.unifiedTabs = {
    [KEY]: [
      {
        id: 't-owner',
        entityId: 't-owner',
        groupId: 'g-owner',
        worktreeId: KEY,
        contentType: 'terminal',
        label: 'Owner',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      },
      {
        id: 't-detached',
        entityId: 't-detached',
        groupId: 'g-detached',
        worktreeId: KEY,
        contentType: 'terminal',
        label: 'Detached',
        customLabel: null,
        color: null,
        sortOrder: 1,
        createdAt: 2
      }
    ]
  }
  session.tabGroups = {
    [KEY]: [
      { id: 'g-owner', worktreeId: KEY, activeTabId: 't-owner', tabOrder: ['t-owner'] },
      { id: 'g-detached', worktreeId: KEY, activeTabId: 't-detached', tabOrder: ['t-detached'] }
    ]
  }
  session.activeGroupIdByWorktree = { [KEY]: 'g-detached' }
  session.activeTabIdByWorktree = { [KEY]: 't-detached' }

  const applied: ChatTabLayoutCommand[] = []
  const queue = createRuntimeChatTabLayoutQueue({
    store: () => null,
    sessionOf: () => session,
    hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
    hostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
    tryHostIdForWorktree: () => LOCAL_EXECUTION_HOST_ID,
    ownerPlacementVisibilityFor: () => ({
      tab: () => true,
      group: (groupId) => groupId === 'g-owner'
    }),
    apply: async (command) => {
      applied.push(command)
      return { ok: true, result: {} }
    },
    answerLayoutWrite: async (request) => ({ ...(await request()), frameSeq: 1 })
  })

  await queue([{ worktreeId: KEY, change: OPEN }])
  await queue([
    {
      worktreeId: KEY,
      change: {
        open: {
          sessionId: 'session-2',
          agent: 'claude',
          tabId: 'chat-2',
          placement: { groupId: 'g-detached' }
        }
      }
    }
  ])

  expect(applied).toEqual([
    {
      type: 'openAgentSessionTab',
      workspace: KEY,
      sessionId: 'session-1',
      agent: 'claude',
      tabId: 'chat-1'
    },
    {
      type: 'openAgentSessionTab',
      workspace: KEY,
      sessionId: 'session-2',
      agent: 'claude',
      tabId: 'chat-2',
      groupId: 'g-detached'
    }
  ])
})
