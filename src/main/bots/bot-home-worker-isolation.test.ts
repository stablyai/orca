import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { listBotChats } from '../runtime/rpc/methods/bots-chats'
import { botChatBaseChat, buildBotChatBase } from './bot-chat-tree-base'
import { makeTestBot } from './bot.test-fixture'

const HOME_CHAT_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const SIDE_CHAT_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
const LIVE_WORKER_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
const LOST_WORKER_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000004')

const NO_BG_RUNS = { botOfLook: () => null, botOfTidyUp: () => null }

function makeRecord(sessionId: string, workspaceId: string, updatedAt = 1_000): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only fields read by bot wiring and chat listing.
  return {
    sessionId,
    provider: 'antigravity',
    location: { kind: 'local', executionHostId: 'local', workspaceId, wslDistro: null },
    ownerObservation: { claimStatus: 'owned' },
    providerHandleChain: [],
    instructionsKey: null,
    updatedAt,
    lastTurn: { at: updatedAt, prompt: 'do work', reply: 'done' }
  } as unknown as AgentSessionRecord
}

describe('structured workers started in a Bot home', () => {
  it('excludes live and lost-identity workers from listBotChats, buildBotChatBase, and botChatBaseChat', () => {
    const bot = makeTestBot({
      id: 'bot-2',
      folder: 'bot-2',
      agent: 'antigravity',
      chatSessionId: HOME_CHAT_ID
    })
    const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
    const workerHandle = mintStructuredWorkerHandle()
    structuredWorkerIdentities.register({
      handle: workerHandle,
      sessionId: LIVE_WORKER_ID,
      agent: 'antigravity',
      paneKey: mintStructuredWorkerPaneKey(LIVE_WORKER_ID),
      processIncarnation: structuredWorkerProcessIncarnation(LIVE_WORKER_ID),
      worktreeId: workspaceId,
      hostScope: { kind: 'local', hostId: 'local' }
    })

    const db = new OrchestrationDb(':memory:')
    db.createDispatchContext({
      taskId: db.createTask({ runId: 'run_legacy_local', spec: 'lost worker' }).id,
      assigneeHandle: mintStructuredWorkerHandle(),
      assigneePaneKey: mintStructuredWorkerPaneKey(LOST_WORKER_ID),
      processIncarnation: structuredWorkerProcessIncarnation(LOST_WORKER_ID),
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })

    try {
      const records = [
        makeRecord(HOME_CHAT_ID, workspaceId, 1_000),
        makeRecord(SIDE_CHAT_ID, workspaceId, 2_000),
        makeRecord(LIVE_WORKER_ID, workspaceId, 3_000),
        makeRecord(LOST_WORKER_ID, workspaceId, 4_000)
      ] as unknown as AgentSessionConversationView[]
      const byId = new Map(records.map((r) => [r.sessionId, r]))
      const store: AgentSessionRecordReader = {
        getRecord: (id) => byId.get(id) ?? null,
        listRecords: () => records
      }

      const listedIds = listBotChats(store, db, bot, HOME_CHAT_ID, NO_BG_RUNS).map((row) => row.id)
      expect(listedIds).toContain(HOME_CHAT_ID)
      expect(listedIds).toContain(SIDE_CHAT_ID)
      expect(listedIds).not.toContain(LIVE_WORKER_ID)
      expect(listedIds).not.toContain(LOST_WORKER_ID)

      const inputs = { bot, workspaceId, links: [], automationById: new Map(), runs: [] }
      const base = buildBotChatBase({ db, backgroundRuns: NO_BG_RUNS }, store, inputs, records)
      expect([...base.chats.keys()]).toContain(HOME_CHAT_ID)
      expect([...base.chats.keys()]).toContain(SIDE_CHAT_ID)
      expect([...base.chats.keys()]).not.toContain(LIVE_WORKER_ID)
      expect([...base.chats.keys()]).not.toContain(LOST_WORKER_ID)
      expect(base.sessionByPaneKey.get(chatPaneKey(LIVE_WORKER_ID))).toBe(LIVE_WORKER_ID)

      expect(
        botChatBaseChat(
          { db, backgroundRuns: NO_BG_RUNS },
          store,
          bot,
          byId.get(SIDE_CHAT_ID)!,
          base
        )?.chatId
      ).toBe(SIDE_CHAT_ID)
      expect(
        botChatBaseChat(
          { db, backgroundRuns: NO_BG_RUNS },
          store,
          bot,
          byId.get(LIVE_WORKER_ID)!,
          base
        )
      ).toBeNull()
      expect(
        botChatBaseChat(
          { db, backgroundRuns: NO_BG_RUNS },
          store,
          bot,
          byId.get(LOST_WORKER_ID)!,
          base
        )
      ).toBeNull()
    } finally {
      structuredWorkerIdentities.forget(workerHandle)
      db.close()
    }
  })
})
