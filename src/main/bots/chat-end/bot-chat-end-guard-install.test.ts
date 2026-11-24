// Ending a bot chat holds off custody writes from the moment the runtime exists: a restart that has
// not yet built a chat host still refuses a Run or Dispatch for a chat being ended, or ended before.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { installChatCustodyGuard } from '../../runtime/orchestration/db/chat-custody-guard'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore,
  openTestAgentSessionRecordStoreSlot
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { retireAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import {
  CHAT_BEING_ENDED,
  CHAT_ENDED,
  fenceChatEnd,
  resetChatEndFencesForTests
} from './bot-chat-end-fence'

const CHAT_ID = '5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e'
const CHAT: OrcaSessionId = isOrcaSessionId(CHAT_ID)
  ? CHAT_ID
  : expect.fail('not an Orca session id')
const CHAT_ADDRESS = `orca_session_id:${CHAT}`

let db: OrchestrationDb
let directory: string

beforeEach(async () => {
  // As after a restart: no guard yet, and no chat host built.
  installChatCustodyGuard(null)
  resetChatEndFencesForTests()
  db = new OrchestrationDb(':memory:')
  directory = await mkdtemp(join(tmpdir(), 'orca-chat-end-guard-install-'))
})

afterEach(async () => {
  db.close()
  resetChatEndFencesForTests()
  await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
  await closeTestAgentSessionRecordStores()
  await rm(directory, { recursive: true, force: true })
})

function newWork(): void {
  db.createRun({
    objective: 'late work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT
  })
}

function newDispatch(): void {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'late work' })
  db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: CHAT_ADDRESS,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
}

/** A chat ended in an earlier run: its record and ended mark are on disk. */
async function endChatInEarlierRun(): Promise<void> {
  const store = await openTestAgentSessionRecordStore(directory)
  await store.reserveOwner({
    sessionId: CHAT,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'bot-home',
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
    expectedFence: null,
    spawnToken: 'spawn-a',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'no answer' },
    operation: {
      callerKey: 'client-1',
      operationId: `1800000000000-${'0'.repeat(31)}1`,
      fingerprint: 'fp-1'
    },
    now: 1_800_000_000_000
  })
  await store.setSessionTabVisibility(CHAT, false, undefined, { background: true })
  await store.setSessionTabVisibility(CHAT, false, undefined, { end: true })
  await closeTestAgentSessionRecordStores()
}

describe('a runtime before any chat host is built', () => {
  it('refuses a Run or Dispatch for a chat being ended', () => {
    const runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(db)
    expect(getStructuredAgentSessionHost()).toBeNull()
    fenceChatEnd([CHAT])

    expect(newWork).toThrow(CHAT_BEING_ENDED)
    expect(newDispatch).toThrow(CHAT_BEING_ENDED)
  })

  it('refuses a Run or Dispatch for a chat ended before the restart; its mail waits', async () => {
    await endChatInEarlierRun()
    const runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(db)
    // Startup opens the chat store before any chat is used; no chat host is built yet.
    await openTestAgentSessionRecordStoreSlot({
      stateDirectory: directory,
      hostId: 'local',
      logger: createStructuredAgentSessionLogger(),
      legacySessionTabIds: []
    })
    expect(getStructuredAgentSessionHost()).toBeNull()

    expect(newWork).toThrow(CHAT_ENDED)
    expect(newDispatch).toThrow(CHAT_ENDED)

    // Mail to an ended chat is kept unread until the chat is reopened, as with a host.
    db.insertMessage({ from: 'term_x', to: CHAT_ADDRESS, subject: 'Written after' })
    expect(
      db.getUndeliveredUnreadMessages(CHAT_ADDRESS, undefined, {}).map((m) => m.subject)
    ).toEqual(['Written after'])
  })
})
