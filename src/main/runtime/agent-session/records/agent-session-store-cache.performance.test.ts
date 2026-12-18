import { afterEach, expect, it, vi } from 'vitest'
import * as viewModule from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { sessionCrewChanges } from '../../orchestration/crew/crew-changes'
import { AgentSessionRecordStore } from './agent-session-record-store'
import { openTestAgentSessionDatabase } from './agent-session-record-store-test-harness'
import { notifyAgentSessionStoreCacheChanges } from './agent-session-store-cache'
import { savedChatFleet, scaleDirectory, scaleRecord } from './agent-session-scale.test-fixture'

type Notify = Parameters<typeof notifyAgentSessionStoreCacheChanges>

afterEach(() => vi.useRealTimers())

/** A chat-tab table of `count` sessions that counts every read of it. */
function countedTabs(count: number, moved: string | null, reads: { count: number }) {
  const ids = Array.from({ length: count }, (_, index) => `session-${index}`)
  return {
    sessionIds: () => {
      reads.count += ids.length
      return ids
    },
    tabIdFor: (id: string) => {
      reads.count += 1
      return id === moved ? 'moved-tab' : `tab-${id}`
    }
  }
}

it.each([100, 1_000])(
  'a chat-tab membership change among %i tabs builds no scope with nobody listening, one address with a listener',
  (count) => {
    const reads = { count: 0 }
    const state = (moved: string | null) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notifier reads only records and the tab table.
      ({
        records: new Map(),
        sessionTabs: countedTabs(count, moved, reads)
      }) as unknown as Notify[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a tab-table write with no record rows.
    const writes = { sessionTabs: {}, records: { remove: [], upsert: [] } } as unknown as Notify[2]

    notifyAgentSessionStoreCacheChanges(state(null), state('session-0'), writes)
    expect(reads.count).toBe(0)

    const notices: string[][] = []
    const stop = sessionCrewChanges.subscribe((facets) => {
      notices.push([...(facets.recordIds ?? [])])
    })
    notifyAgentSessionStoreCacheChanges(state(null), state('session-0'), writes)
    stop()
    expect(notices).toEqual([['session-0']])
  }
)

// PR #63326: startup restart bookkeeping must not retain a view for every saved chat.
it('projects startup records without admitting them to the conversation cache', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 2_000_000 })
  const journalDatabase = await openTestAgentSessionDatabase(await scaleDirectory())
  const unreadable = viewModule.agentSessionConversationView(scaleRecord('unreadable'))
  const project = vi.spyOn(viewModule, 'agentSessionConversationView')
  const store = AgentSessionRecordStore.open({
    journalDatabase,
    hostId: 'local',
    legacySessionTabIds: [],
    teammateHomeBots: () => [],
    records: {
      records: new Map([['readable', scaleRecord('readable')]]),
      unreadableRecords: new Map([
        ['unreadable', { reason: 'future format', raw: null, conversation: unreadable }],
        ['invalid', { reason: 'invalid row', raw: null }]
      ]),
      operations: new Map(),
      retiredClaimKeys: [],
      sessionTabs: null,
      clearPredecessors: new Map()
    }
  })

  expect(store.replacedRuntime('readable')).toEqual({ fence: 7, lastProvenAliveAt: 30_000 })
  expect(store.replacedRuntime('unreadable')).toEqual({ fence: 7, lastProvenAliveAt: 30_000 })
  expect(store.replacedRuntime('invalid')).toBeUndefined()
  const startupView = project.mock.results[0]?.value
  const visible = store.listConversations()
  expect(visible.map((view) => view.sessionId)).toEqual(['readable', 'unreadable'])
  expect(visible[0]).toEqual(startupView)
  expect(visible[0]).not.toBe(startupView)
  expect(store.getConversation('readable')).toBe(visible[0])
})

// PR #63326: repeated listings must not rebuild every saved chat's view.
it('reuses the views of 28,000 saved chats until their rows change', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 2_000_000 })
  const project = vi.spyOn(viewModule, 'agentSessionConversationView')
  const { store } = await savedChatFleet(28_000)
  project.mockClear()
  const first = store.listConversations()
  expect(project.mock.calls).toHaveLength(28_000)
  project.mockClear()

  const second = store.listConversations()
  expect(second).toHaveLength(28_000)
  expect(second).not.toBe(first)
  expect(second.filter((view, index) => view !== first[index])).toHaveLength(0)
  expect(store.getConversation('chat-00000')).toBe(first[0])
  expect(project.mock.calls).toHaveLength(0)

  await store.setConversationName('chat-00000', 'Build status')

  const changed = store.listConversations()
  expect(changed[0]?.conversationName).toBe('Build status')
  expect(first[0]?.conversationName).toBeUndefined()
  expect(store.getConversation('chat-00000')).toBe(changed[0])
  expect(changed.filter((view, index) => view !== first[index])).toHaveLength(1)
  expect(project.mock.calls).toHaveLength(1)
})
