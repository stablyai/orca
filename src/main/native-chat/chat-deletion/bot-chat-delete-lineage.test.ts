import { expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { AgentSessionClearIndex } from '../../runtime/agent-session/records/agent-session-record-lineage'
import type { AgentSessionStoreState } from '../../runtime/agent-session/records/agent-session-store-state'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { closedChatLineage } from './bot-chat-delete-lineage'

it('reads a committed continuation on the next recheck and refuses its ambiguous ancestry', () => {
  const root = testOrcaSessionId('selected-root')
  const next = testOrcaSessionId('continuation')
  const other = testOrcaSessionId('other-predecessor')
  const record = agentSessionRecordFixture({ sessionId: root })
  const continuation = agentSessionRecordFixture({ sessionId: next })
  const clearsIntoNext = (sessionId: string) =>
    agentSessionRecordFixture({
      sessionId,
      conversationCommand: {
        command: 'clear',
        phase: 'committed',
        state: 'completed',
        callerKey: 'test',
        operationId: sessionId,
        replacementSessionId: next
      }
    })
  const state = (records: (typeof record)[]): AgentSessionStoreState => ({
    records: new Map(records.map((item) => [item.sessionId, item])),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: null
  })
  const index = new AgentSessionClearIndex(new Map())
  let current = state([record])
  const store = {
    getRecord: (id: string) => current.records.get(id) ?? null,
    getConversation: (id: string) => {
      const item = current.records.get(id)
      return item ? agentSessionConversationView(item) : null
    },
    listClearedFrom: (id: string) => index.list(id)
  }
  const prepared = closedChatLineage(store, root)
  expect(prepared?.records.map((item) => item.sessionId)).toEqual([root])

  const extended = state([clearsIntoNext(root), continuation])
  index.applyCommitted(current, extended, {
    upsert: [
      [root, ''],
      [next, '']
    ],
    remove: []
  })
  current = extended
  expect(closedChatLineage(store, root)?.records.map((item) => item.sessionId)).toEqual([
    root,
    next
  ])

  const ambiguous = state([clearsIntoNext(root), continuation, clearsIntoNext(other)])
  index.applyCommitted(current, ambiguous, { upsert: [[other, '']], remove: [] })
  current = ambiguous
  expect(closedChatLineage(store, root)).toBeNull()
})
