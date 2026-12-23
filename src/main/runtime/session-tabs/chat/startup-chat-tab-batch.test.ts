import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ChatTabChange } from './agent-session-tab-layout'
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
afterEach(async () => {
  await closeTrackedTopologyStores()
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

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

it('opens a chat in the empty split group its client launched it from', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-chat-split-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const store = await openTopologyStore(directory, emptyTerminalSessionProfile())
  const workspace = FIXTURE_GIT_WORKTREE_ID
  const groupsNow = () =>
    (store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabGroups?.[workspace] ?? []).map(
      ({ id, tabOrder }) => ({ id, tabOrder })
    )
  const queue = createRuntimeChatTabLayoutQueue({
    store: () => store,
    sessionOf: () => store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID),
    hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
    hostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
    tryHostIdForWorktree: () => LOCAL_EXECUTION_HOST_ID,
    ownerPlacementVisibilityFor: () => undefined,
    apply: (command, run) => store.applyLayoutCommand(command, [LOCAL_EXECUTION_HOST_ID], run),
    openInSplit: () => Promise.reject(new Error('no split asked for')),
    answerLayoutWrite: async (request) => ({ ...(await request()), frameSeq: 1 })
  })
  const open = (id: string, placement?: { groupId: string }) =>
    queue([
      {
        worktreeId: workspace,
        change: { open: { sessionId: id, agent: 'codex', tabId: `tab-${id}`, placement } }
      }
    ])

  await open('first')
  const [root] = groupsNow()
  await store.applyLayoutCommand(
    {
      type: 'createEmptyGroup',
      workspace,
      groupId: 'split',
      split: { besideGroupId: root!.id, direction: 'down' }
    },
    [LOCAL_EXECUTION_HOST_ID]
  )
  await open('unplaced')
  await open('placed', { groupId: 'split' })

  expect(groupsNow()).toEqual([
    { id: root!.id, tabOrder: ['tab-first', 'tab-unplaced'] },
    { id: 'split', tabOrder: ['tab-placed'] }
  ])
})
