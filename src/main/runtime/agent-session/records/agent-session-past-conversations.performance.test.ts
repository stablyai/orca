import { afterEach, describe, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  encodeAgentSessionRecord,
  type AgentSessionPastConversation
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { findResumeOwnership } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import type { DeletedChatConversation } from '../../../native-chat/chat-deletion/deleted-chats'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { prepareAgentSessionStoreCachePatch } from './agent-session-store-cache'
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

const pastIds = (count: number) => Array.from({ length: count }, (_, i) => `past-${i}`)

function withPast(
  sessionId: string,
  provider: 'claude' | 'codex',
  nativeId: string,
  past: readonly string[]
): AgentSessionRecord {
  const base = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId, claimStatus: 'released', ownerProcess: null })
  )
  const handle =
    provider === 'claude' ? claudeProviderHandle(nativeId, null) : codexProviderHandle(nativeId)
  return {
    ...base,
    sessionId,
    provider,
    providerHandleChain: [{ ...base.providerHandleChain[0]!, handle }],
    pastConversations: past.map((id) => ({ provider: 'claude', nativeId: id }))
  }
}

/** A store over the real key index that counts every past id read. */
function countedStore(
  chats: readonly AgentSessionRecord[],
  onDelete: (conversations: readonly DeletedChatConversation[]) => void = () => {}
) {
  let reads = 0
  const counted = (nativeId: string): AgentSessionPastConversation => ({
    provider: 'claude',
    get nativeId() {
      reads += 1
      return nativeId
    }
  })
  const saved: AgentSessionStoreState = {
    records: new Map(
      chats.map((chat) => [
        chat.sessionId,
        {
          ...chat,
          pastConversations: chat.pastConversations?.map(({ nativeId }) => counted(nativeId))
        }
      ])
    ),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: null
  }
  const indexes = new AgentSessionConversationKeyIndexes()
  type Keys = Parameters<typeof indexes.conversations>[1]
  const install = () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume and delete touch only these host members.
    setStructuredAgentSessionHost({
      deps: {
        adapter: {},
        store: {
          hostId: 'local',
          getRecord: (id: string) => saved.records.get(id) ?? null,
          listRecords: () => [...saved.records.values()],
          getConversation: (id: string) => getAgentSessionConversation(saved, id),
          listConversations: () => listAgentSessionConversations(saved),
          conversationsKeyedBy: (keys: Keys, key: string) =>
            indexes.conversations(saved, keys, key),
          conversationIdsKeyedBy: (keys: Keys, key: string) =>
            indexes.get(saved, keys).sessionIds(key),
          forgetChat: async ({
            conversations
          }: {
            conversations: () => readonly DeletedChatConversation[]
          }) => {
            onDelete(conversations())
            return true
          }
        }
      },
      hasSession: () => false,
      isSessionTabVisible: () => false,
      serialize: (_id: string, work: () => unknown) => work(),
      mutations: { removeStatus: () => {} }
    } as never)
  return { saved, install, reads: () => reads }
}

const fakeRuntime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members.
  ({
    ensureStructuredAgentSessionHost: async () => {},
    reconcileStructuredQuestionAttention: () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    getExistingOrchestrationDb: () => null
  }) as unknown as OrcaRuntimeService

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

  it('keeps the same past list object through a save that leaves it alone', () => {
    const chat = withPast('chat-saved', 'claude', 'c-1', pastIds(100))
    const { saved } = countedStore([chat])
    const renewed = { ...chat, updatedAt: chat.updatedAt + 10_000 }
    const { next, writes } = prepareAgentSessionStoreCachePatch(saved, [
      {
        records: {
          upsert: [[chat.sessionId, JSON.stringify(encodeAgentSessionRecord(renewed))]],
          remove: []
        },
        operations: { upsert: [], remove: [] },
        retiredClaimKeys: null,
        sessionTabs: null
      }
    ])
    expect(writes?.records.upsert).toHaveLength(1)
    expect(next.records.get(chat.sessionId)?.pastConversations).toBe(
      saved.records.get(chat.sessionId)?.pastConversations
    )
  })

  it.each([100, 1_000])(
    'reads no unrelated past id to resume a row, with %i past conversations in another chat',
    (count) => {
      const { reads, install } = countedStore([
        withPast('chat-long', 'claude', 'c-long', pastIds(count)),
        withPast('chat-short', 'codex', 'x-short', ['short-past'])
      ])
      install()
      const find = (sessionId: string) =>
        findResumeOwnership({ agent: 'claude', sessionId, filePath: `/c/${sessionId}.jsonl` })
      // The first lookup builds the index, which visits every link once.
      find('warm-up')
      const before = reads()
      expect(find('absent')).toBeNull()
      expect(find('short-past')?.sessionId).toBe('chat-short')
      // Only the short chat's one entry is projected.
      expect(reads() - before).toBe(1)
    }
  )

  it.each([100, 1_000])(
    'reads a survivor once to delete a chat sharing %i conversations with it',
    async (count) => {
      const deleted: DeletedChatConversation[] = []
      const { reads, install } = countedStore(
        [
          withPast('chat-leaving', 'codex', 'x-leaving', pastIds(count)),
          withPast('chat-staying', 'codex', 'x-staying', pastIds(count))
        ],
        (conversations) => deleted.push(...conversations)
      )
      install()
      findResumeOwnership({ agent: 'claude', sessionId: 'warm-up', filePath: '' })
      const before = reads()
      expect(await deleteOrcaChat(fakeRuntime(), 'chat-leaving')).toEqual({ outcome: 'deleted' })
      expect(deleted).toEqual([{ provider: 'codex', providerSessionId: 'x-leaving' }])
      // Each chat's list once.
      expect(reads() - before).toBe(2 * count)
    }
  )
})
