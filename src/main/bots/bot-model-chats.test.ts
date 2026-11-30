import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import { readBotModelChats } from './bot-model-chats'

const HOME = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const CHAT = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const WORKER = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const CLAUDE_CHAT = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
const ELSEWHERE = testOrcaSessionId('55555555-5555-4555-8555-555555555555')

const bot = { agent: 'codex' as const, folderWorkspaceId: 'bot-home', chatSessionId: HOME }
const opened: { db: OrchestrationDb; dir: string }[] = []

afterEach(() => {
  for (const { db, dir } of opened.splice(0)) {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

function openDb(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-model-chats-'))
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  opened.push({ db, dir })
  return db
}

function conversation(sessionId: string, provider: string, workspaceId = bot.folderWorkspaceId) {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({
    ...base,
    provider,
    options: { model: 'gpt-6.1-sol', effort: 'high' },
    location: { ...base.location, workspaceId: folderWorkspaceKey(workspaceId) }
  })
}

describe('readBotModelChats', () => {
  it('reaches the bot’s own chats and leaves a Dispatch’s worker in its home and other agents’ chats alone', () => {
    const db = openDb()
    // A Dispatch given to a chat by its address records no process incarnation.
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'review' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `orca_session_id:${WORKER}`,
      creator: { kind: 'session', orcaSessionId: HOME },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const records = [
      conversation(HOME, 'codex'),
      conversation(CHAT, 'codex'),
      conversation(WORKER, 'codex'),
      conversation(CLAUDE_CHAT, 'claude'),
      conversation(ELSEWHERE, 'codex', 'another-bot')
    ]
    const store = {
      getRecord: (id: string) => records.find((record) => record.sessionId === id) ?? null,
      listRecords: () => records
    }
    const chats = readBotModelChats(store, db, bot, {
      botOfLook: () => null,
      botOfTidyUp: () => null
    })

    expect(
      Object.fromEntries(chats.map((chat) => [chat.sessionId, chat.skip ?? 'reached']))
    ).toEqual({
      [HOME]: 'reached',
      [CHAT]: 'reached',
      [WORKER]: 'worker',
      [CLAUDE_CHAT]: 'provider-mismatch'
    })
    expect(chats.find((chat) => chat.home)?.sessionId).toBe(HOME)
  })
})
