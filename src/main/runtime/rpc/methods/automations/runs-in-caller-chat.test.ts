import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecordReader } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { readCallerBotChatFromStore } from '../bots-chats'

const HOME_ROOT = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const HOME_NEXT = testOrcaSessionId('11111111-1111-4111-8111-222222222222')
const THREAD_ROOT = testOrcaSessionId('22222222-2222-4222-8222-111111111111')
const THREAD_NEXT = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const CLOSED_CHAT = testOrcaSessionId('33333333-3333-4333-8333-111111111111')
const BOT_HOME = 'bot-1-home'

function fakeRecord(
  sessionId: string,
  replacementSessionId?: string
): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readCallerBotChatFromStore reads only sessionId, location, and conversationCommand.
  return {
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: folderWorkspaceKey(BOT_HOME),
      workspaceKind: 'folder'
    },
    ...(replacementSessionId
      ? {
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId
          }
        }
      : {})
  } as AgentSessionConversationView
}

describe('readCallerBotChatFromStore', () => {
  it('resolves non-Home, cleared, Home, and closed chats without scanning listRecords', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const records = new Map<string, AgentSessionConversationView>([
        [HOME_ROOT, fakeRecord(HOME_ROOT, HOME_NEXT)],
        [HOME_NEXT, fakeRecord(HOME_NEXT)],
        [THREAD_ROOT, fakeRecord(THREAD_ROOT, THREAD_NEXT)],
        [THREAD_NEXT, fakeRecord(THREAD_NEXT)],
        [CLOSED_CHAT, fakeRecord(CLOSED_CHAT)]
      ])
      const listRecords = vi.fn(() => {
        throw new Error('listRecords must not be called for keyed caller lookup')
      })
      const store: AgentSessionRecordReader = {
        getRecord: (id) => records.get(id) ?? null,
        listRecords,
        isSessionTabRetired: (id) => id === CLOSED_CHAT
      }
      const runtime = {
        getOrchestrationDb: () => db,
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      }
      const bot = { folderWorkspaceId: BOT_HOME, chatSessionId: HOME_ROOT }

      expect(readCallerBotChatFromStore(runtime, store, bot, THREAD_NEXT)).toEqual({
        id: THREAD_NEXT,
        home: false
      })
      expect(readCallerBotChatFromStore(runtime, store, bot, THREAD_ROOT)).toEqual({
        id: THREAD_NEXT,
        home: false
      })
      expect(readCallerBotChatFromStore(runtime, store, bot, HOME_NEXT)).toEqual({
        id: HOME_NEXT,
        home: true
      })
      expect(readCallerBotChatFromStore(runtime, store, bot, HOME_ROOT)).toEqual({
        id: HOME_NEXT,
        home: true
      })
      expect(readCallerBotChatFromStore(runtime, store, bot, CLOSED_CHAT)).toBeNull()
      expect(listRecords).not.toHaveBeenCalled()
    } finally {
      db.close()
    }
  })
})
