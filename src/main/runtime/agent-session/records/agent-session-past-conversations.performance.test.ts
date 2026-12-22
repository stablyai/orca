import { afterEach, describe, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionPastConversation } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { historySession } from '../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { AgentSessionConversationKeyIndexes } from './agent-session-conversation-key-index'
import { retainAgentSessionPastConversations } from './agent-session-past-conversations'
import {
  getAgentSessionConversation,
  listAgentSessionConversations,
  type AgentSessionStoreState
} from './agent-session-store-state'

afterEach(() => setStructuredAgentSessionHost(null))

function countedPastList(count: number) {
  let reads = 0
  const raw: AgentSessionPastConversation[] = Array.from({ length: count }, (_, i) => ({
    provider: i % 2 === 0 ? 'claude' : 'codex',
    nativeId: `019fd532-7c11-7a90-b6de-${String(i).padStart(12, '0')}`
  }))
  const proxy = new Proxy(raw, {
    get(target, prop, receiver) {
      reads += 1
      return Reflect.get(target, prop, receiver)
    }
  })
  return { proxy, reads: () => reads }
}

describe('pastConversations hot-path work contracts', () => {
  it.each([0, 100, 1_000])(
    'does zero past-list work on lease renewal, turn update, resume-point revision and append with %i past conversations',
    (count) => {
      const counted = countedPastList(count)
      const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'chat-hot' }))
      const before = {
        ...base,
        ...(count > 0 ? { pastConversations: counted.proxy } : {})
      }

      // 1. Lease renewal (active chain reference unchanged).
      const renewed = {
        ...before,
        lease: { ...before.lease, leaseDeadlineAt: before.lease.leaseDeadlineAt + 10_000 }
      }
      expect(retainAgentSessionPastConversations(before, renewed)).toBe(renewed)
      expect(counted.reads()).toBe(0)

      // 2. Turn update (lastTurn changed, active chain reference unchanged).
      const turned = {
        ...before,
        lastTurn: { itemId: 'turn-1', at: 1_000_000, state: 'settled' as const }
      }
      expect(retainAgentSessionPastConversations(before, turned)).toBe(turned)
      expect(counted.reads()).toBe(0)

      // 3. Claude resume-point revision (new chain array, same nativeId, updated leafUuid).
      const revised = {
        ...before,
        providerHandleChain: [
          {
            ...before.providerHandleChain[0]!,
            handle: claudeProviderHandle('provider-session-alpha-1', 'leaf-2')
          }
        ]
      }
      expect(retainAgentSessionPastConversations(before, revised)).toBe(revised)
      expect(counted.reads()).toBe(0)

      // 4. Resume link append (prior chain stays as prefix).
      const appended = {
        ...before,
        providerHandleChain: [
          ...before.providerHandleChain,
          {
            ...before.providerHandleChain[0]!,
            linkId: 'link-2',
            origin: 'resumed' as const
          }
        ]
      }
      expect(retainAgentSessionPastConversations(before, appended)).toBe(appended)
      expect(counted.reads()).toBe(0)

      // 5. Leaving active list (switch / clear) reads pastConversations and appends once.
      const switched = { ...before, provider: 'codex', providerHandleChain: [] }
      const committed = retainAgentSessionPastConversations(before, switched)
      expect(committed).not.toBe(switched)
      expect(committed.pastConversations).toHaveLength(count + 1)
      expect(committed.pastConversations?.at(-1)).toEqual({
        provider: 'claude',
        nativeId: 'provider-session-alpha-1'
      })
    }
  )

  it.each([300, 3_000, 30_000])(
    'performs exactly one ownership index lookup per listed history row at %i rows',
    (rowCount) => {
      const chatCount = Math.min(rowCount, 1_000)
      const records = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
      for (let i = 0; i < chatCount; i++) {
        const sid = `chat-${i}`
        const lease = agentSessionLeaseFixture({ sessionId: sid })
        const rec = agentSessionRecordFixture(lease)
        const nativeId = `019fd532-7c11-7a90-b6de-${String(i).padStart(12, '0')}`
        records.set(sid, {
          ...rec,
          sessionId: sid,
          provider: 'codex',
          providerHandleChain: [
            { ...rec.providerHandleChain[0]!, handle: codexProviderHandle(nativeId) }
          ],
          ...(i % 3 === 0
            ? {
                pastConversations: [
                  {
                    provider: 'claude',
                    nativeId: `019fd532-7c11-7a90-past-${String(i).padStart(12, '0')}`
                  }
                ]
              }
            : {})
        })
      }
      const state: AgentSessionStoreState = {
        records,
        operations: new Map(),
        retiredClaimKeys: [],
        unreadableRecords: new Map(),
        sessionTabs: null
      }
      const indexes = new AgentSessionConversationKeyIndexes()
      let lookupCalls = 0
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection touches only these store methods.
      setStructuredAgentSessionHost({
        deps: {
          store: {
            hostId: 'local',
            getRecord: (id: string) => state.records.get(id) ?? null,
            getConversation: (id: string) => getAgentSessionConversation(state, id),
            listConversations: () => listAgentSessionConversations(state),
            conversationsKeyedBy: (
              keys: Parameters<typeof indexes.conversations>[1],
              key: string
            ) => {
              lookupCalls += 1
              return indexes.conversations(state, keys, key)
            }
          }
        }
      } as never)

      const sessions = Array.from({ length: rowCount }, (_, i) => {
        const isPast = i < chatCount && i % 3 === 0
        const agent = isPast ? 'claude' : 'codex'
        const sid = isPast
          ? `019fd532-7c11-7a90-past-${String(i).padStart(12, '0')}`
          : `019fd532-7c11-7a90-b6de-${String(i).padStart(12, '0')}`
        return historySession({
          id: `local:${agent}:${sid}`,
          agent,
          sessionId: sid,
          filePath: `/sessions/${sid}.jsonl`
        })
      })

      const result = projectStructuredAiVaultSessions(
        { sessions, issues: [], scannedAt: '2026-08-11T00:00:00.000Z' },
        OPENS_EVERY_STRUCTURED_CHAT
      )
      expect(lookupCalls).toBe(rowCount)
      expect(result.sessions[0]?.structuredSession?.sessionId).toBe('chat-0')
    }
  )
})
