import { expect, it, vi } from 'vitest'
import { sessionCrewChanges } from '../../orchestration/crew/crew-changes'
import {
  adoptAgentSessionStoreCachePatch,
  notifyAgentSessionStoreCacheChanges,
  prepareAgentSessionStoreCachePatch
} from './agent-session-store-cache'
import { AgentSessionTabTable } from './agent-session-tab-table'
import { AgentSessionWorkspaceTabIndex } from './agent-session-workspace-tab-index'
import { scaleRecord } from './agent-session-scale.test-fixture'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionStoreState } from './agent-session-store-state'

type Notify = Parameters<typeof notifyAgentSessionStoreCacheChanges>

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

it.each([750, 7_500])('index adoption touches one chat when closing a tab among %i', (count) => {
  const ids = Array.from({ length: count }, (_, index) => `session-${index}`)
  const rows = new Map(ids.map((id) => [id, scaleRecord(id, `workspace-${id}`)]))
  const tabs = ids.map((sessionId) => ({ sessionId, tabId: `tab-${sessionId}` }))
  const state: AgentSessionStoreState = {
    records: rows,
    sessionTabs: new AgentSessionTabTable(tabs.map(({ sessionId, tabId }) => [tabId, sessionId])),
    unreadableRecords: new Map(),
    operations: new Map(),
    retiredClaimKeys: []
  }
  const index = new AgentSessionWorkspaceTabIndex(state, [])
  const affected = 'session-0'
  const patch = prepareAgentSessionStoreCachePatch(state, [
    {
      records: {
        upsert: [[affected, JSON.stringify(encodeAgentSessionRecord(rows.get(affected)!))]],
        remove: []
      },
      operations: { upsert: [], remove: [] },
      retiredClaimKeys: null,
      sessionTabs: {
        recorded: true,
        tabs: tabs.slice(1),
        background: null,
        backgroundBackfilled: false
      }
    }
  ])
  const read = vi.spyOn(state.records, 'get')
  const visible = vi.spyOn(state.sessionTabs!, 'sessionIds')
  expect(index.sessions('workspace-session-0')).toEqual(new Set(['session-0']))
  adoptAgentSessionStoreCachePatch(state, patch, index)
  expect(read.mock.calls.length).toBeLessThanOrEqual(1)
  expect(visible).not.toHaveBeenCalled()
  expect(index.sessions('workspace-session-0').size).toBe(0)
  expect(index.sessions('workspace-session-1')).toEqual(new Set(['session-1']))
})
