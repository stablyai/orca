import { expect, it } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { applyWebSessionTabsSnapshot } from '../snapshots/snapshot-api'
import {
  ENV,
  NOW,
  WT,
  makeSnapshot,
  makeState
} from '../testing/web-session-tabs-sync.test-fixture'
import { recordDirectlyOpenedChat } from './directly-opened-chat-tabs'

it('startup and older inventories cannot erase an early chat before the current inventory', () => {
  const chat: Tab = {
    id: 'agent-session:linked',
    entityId: 'linked',
    executionHostId: 'runtime:web-env-1',
    worktreeId: WT,
    groupId: 'group',
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    label: 'Linked chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW
  }
  const other = { ...chat, id: 'agent-session:other', entityId: 'other', sortOrder: 1 }
  const state = makeState({
    unifiedTabsByWorktree: { [WT]: [chat, other] },
    groupsByWorktree: {
      [WT]: [
        {
          id: chat.groupId,
          worktreeId: WT,
          activeTabId: chat.id,
          tabOrder: [chat.id, other.id]
        }
      ]
    },
    activeGroupIdByWorktree: { [WT]: chat.groupId }
  })
  recordDirectlyOpenedChat(ENV, WT, chat.entityId, {
    tabId: chat.id,
    hostTabId: chat.id,
    registration: undefined,
    connectionGeneration: 0,
    receivedFrame: 5,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 5
  })

  const startup = {
    ...state,
    ...applyWebSessionTabsSnapshot(
      state,
      makeSnapshot([], { publicationEpoch: 'none', snapshotVersion: 0 }),
      ENV
    )
  }
  const delayedList = {
    ...startup,
    ...applyWebSessionTabsSnapshot(
      startup,
      makeSnapshot([], { publicationEpoch: 'epoch-0', snapshotVersion: 9 }),
      ENV,
      NOW,
      { requestReceivedFrame: 4 }
    )
  }
  expect(delayedList.unifiedTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([chat.id])

  const older = {
    ...delayedList,
    ...applyWebSessionTabsSnapshot(delayedList, makeSnapshot([], { snapshotVersion: 4 }), ENV)
  }
  expect(older.unifiedTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([chat.id])
  expect(older.groupsByWorktree[WT]?.[0].activeTabId).toBe(chat.id)

  const newer = {
    ...older,
    ...applyWebSessionTabsSnapshot(
      older,
      makeSnapshot([], { publicationEpoch: 'epoch-2', snapshotVersion: 1 }),
      ENV,
      NOW,
      { requestReceivedFrame: 6 }
    )
  }
  expect(newer.unifiedTabsByWorktree[WT] ?? []).toEqual([])
})
