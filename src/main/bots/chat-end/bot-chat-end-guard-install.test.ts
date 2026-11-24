// Ending a bot chat holds off new work from the moment the runtime exists. After a restart, before any
// chat host is built, a chat ended earlier still refuses custody, turns, thread links and automation
// targets by any session of its /clear lineage; while a profile's saved chats aren't open, they wait.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { installChatCustodyGuard } from '../../runtime/orchestration/db/chat-custody-guard'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore,
  openTestAgentSessionRecordStoreSlot
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { retireAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  installStructuredAgentSessionTurnGate,
  structuredAgentSessionTurnRefusal
} from '../../native-chat/agent-session-wire/operations/structured-agent-session-turn-gate'
import { installBotChatEndGuards } from './bot-chat-end-guards'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { assertAutomationBotAtWrite } from '../../runtime/integrations/automations/runtime-automation-target'
import { writeChatLink } from '../../external-conversations/external-conversation-link-writes'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-link-index'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { makeTestBot } from '../bot.test-fixture'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-host-database'
import {
  CHAT_BEING_ENDED,
  CHAT_ENDED,
  CHAT_END_UNVERIFIABLE,
  fenceChatEnd
} from './bot-chat-end-fence'

function sessionId(id: string): OrcaSessionId {
  return isOrcaSessionId(id) ? id : expect.fail(`not an Orca session id: ${id}`)
}

/** The chat's first session; a committed /clear continued it in SUCCESSOR, which was then ended. */
const ROOT = sessionId('5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e')
const SUCCESSOR = sessionId('6c7d8e9f-0a1b-4c2d-8e3f-4a5b6c7d8e9f')
const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home' })

let db: OrchestrationDb
let directory: string

beforeEach(async () => {
  db = new OrchestrationDb(':memory:')
  directory = await mkdtemp(join(tmpdir(), 'orca-chat-end-guard-install-'))
  testState.dir = directory
})

afterEach(async () => {
  // As before a restart: no guard, no end in progress, and no runtime serving a profile.
  installBotChatEndGuards()
  installChatCustodyGuard(null)
  installStructuredAgentSessionTurnGate(null)
  db.close()
  await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
  await closeTestAgentSessionRecordStores()
  await closeTestStores()
  await rm(directory, { recursive: true, force: true })
})

/** A runtime serving this directory's profile, whose saved chats its chat store opens. */
function restart(profile: RuntimeStore | null = createStore()): void {
  new OrcaRuntimeService(profile).setOrchestrationDb(db)
  expect(getStructuredAgentSessionHost()).toBeNull()
}

/** Startup opens the chat store before any chat is used; no chat host is built by it. */
function openChatStore() {
  return openTestAgentSessionRecordStoreSlot({
    stateDirectory: directory,
    hostId: 'local',
    logger: createStructuredAgentSessionLogger(),
    legacySessionTabIds: []
  })
}

/** The refusal a write threw, code and message, for the three states a chat can refuse in. */
function refusal(write: () => void): { code: string; message: string } {
  try {
    write()
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return { code: error.code, message: error.message }
    }
    throw error
  }
  return expect.fail('the write was taken')
}

const BEING_ENDED = { code: 'agent_session_conflict', message: CHAT_BEING_ENDED }
const ENDED = { code: 'chat_ended', message: CHAT_ENDED }
const UNVERIFIABLE = { code: 'agent_session_conflict', message: CHAT_END_UNVERIFIABLE }

function newRun(): void {
  db.createRun({
    objective: 'late work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: ROOT
  })
}

function newDispatch(): void {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'late work' })
  db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `orca_session_id:${ROOT}`,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
}

function automationKeepingChat(): void {
  const settings = { botsEnabled: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the write check reads only settings and bots.
  const store = { getSettings: () => settings, getBots: () => [BOT] } as unknown as RuntimeStore
  assertAutomationBotAtWrite(store, {
    botId: BOT.id,
    runsIn: 'chat',
    chat: { sessionId: ROOT },
    resultsTo: 'chat'
  })
}

function threadLink(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the chat's refusal comes before any link read.
  const links = {} as ExternalConversationLinkStore
  writeChatLink(
    links,
    { source: 'slack', externalId: 'thread-1' },
    { worktreeId: 'folder:bot-home', sessionId: ROOT, agent: 'claude' }
  )
}

/** A chat whose /clear continued it in SUCCESSOR, ended in an earlier run: the end marked SUCCESSOR. */
async function endClearedChatInEarlierRun(): Promise<void> {
  const location = { workspaceId: 'folder:bot-home', workspaceKind: 'folder' as const }
  await seedTestAgentSessionRecordStore(directory, {
    records: [
      agentSessionRecordFixture({
        sessionId: ROOT,
        location,
        conversationCommand: {
          command: 'clear',
          phase: 'committed',
          state: 'completed',
          callerKey: 'desktop',
          operationId: 'clear-1',
          replacementSessionId: SUCCESSOR
        }
      }),
      agentSessionRecordFixture({ sessionId: SUCCESSOR, location })
    ]
  })
  const store = await openTestAgentSessionRecordStore(directory)
  await store.setSessionTabVisibility(SUCCESSOR, false, undefined, { background: true })
  await store.setSessionTabVisibility(SUCCESSOR, false, undefined, { end: true })
  expect(store.isSessionEnded(SUCCESSOR)).toBe(true)
  expect(store.isSessionEnded(ROOT)).toBe(false)
  await closeTestAgentSessionRecordStores()
}

describe('a restarted runtime before any chat host is built', () => {
  it('refuses a Run or Dispatch for a chat being ended', async () => {
    restart()
    await openChatStore()
    fenceChatEnd([ROOT])

    expect(refusal(newRun)).toEqual(BEING_ENDED)
    expect(refusal(newDispatch)).toEqual(BEING_ENDED)
  })

  it('refuses new work for an ended chat by the first session of its /clear lineage', async () => {
    await endClearedChatInEarlierRun()
    restart()
    await openChatStore()

    expect(refusal(newRun)).toEqual(ENDED)
    expect(refusal(newDispatch)).toEqual(ENDED)
    expect(structuredAgentSessionTurnRefusal(ROOT)?.refusal).toMatchObject({
      code: 'agent_session_operation_invalid',
      message: CHAT_ENDED
    })
    expect(automationKeepingChat).toThrow(CHAT_ENDED)
    expect(threadLink).toThrow(CHAT_ENDED)
    expect(db.listRuns().runs.filter((run) => run.legacy === 0)).toHaveLength(0)
  })

  it('holds all of it off while the chat store is still opening, and judges it once open', async () => {
    await endClearedChatInEarlierRun()
    restart()
    const opening = openChatStore()

    expect(refusal(newRun)).toEqual(UNVERIFIABLE)
    expect(refusal(newDispatch)).toEqual(UNVERIFIABLE)
    expect(structuredAgentSessionTurnRefusal(ROOT)?.refusal).toMatchObject(UNVERIFIABLE)
    expect(automationKeepingChat).toThrow(CHAT_END_UNVERIFIABLE)
    expect(threadLink).toThrow(CHAT_END_UNVERIFIABLE)

    await opening
    expect(refusal(newRun)).toEqual(ENDED)
  })

  it('holds it off when the chat store failed to open', async () => {
    await endClearedChatInEarlierRun()
    await writeFile(journalDomainDatabasePath(directory), 'not a database')
    restart()
    await expect(openChatStore()).rejects.toThrow()

    expect(refusal(newRun)).toEqual(UNVERIFIABLE)
    expect(refusal(newDispatch)).toEqual(UNVERIFIABLE)
    expect(structuredAgentSessionTurnRefusal(ROOT)?.refusal).toMatchObject(UNVERIFIABLE)
  })

  it('holds nothing off on a runtime that serves no profile, which has no saved chat', () => {
    restart(null)

    newRun()
    newDispatch()
    expect(structuredAgentSessionTurnRefusal(ROOT)).toBeNull()
  })
})
