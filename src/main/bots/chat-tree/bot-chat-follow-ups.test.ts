import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import { makeTestBot } from '../core/bot.test-fixture'
import { readBotChatTree, type BotChatTreeHost } from './bot-chat-tree-host'

const CHAT = testOrcaSessionId('parent-chat')
const KEPT = testOrcaSessionId('kept-worker')

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

/** A settled Dispatch `creator` started, whose worker ran in its own chat in `worktreeId`. */
function chatWorker(
  orchestration: OrchestrationDb,
  worker: typeof KEPT,
  worktreeId: string,
  { creator = CHAT, spec = worker }: { creator?: typeof CHAT; spec?: string } = {}
): string {
  const dispatch = orchestration.dispatches.createDispatchContext({
    taskId: orchestration.tasks.createTask({ runId: 'run_legacy_local', spec }).id,
    assigneeHandle: formatOrcaSessionAddress(worker),
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  orchestration.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'stopped', ?)"
    )
    .run(dispatch.id, worktreeId)
  orchestration.dispatchCompletion.failDispatch(dispatch.id, 'stopped')
  return dispatch.id
}

const parentChatLink: ExternalConversationLink = {
  source: 'slack',
  externalId: 'x',
  sessionId: CHAT,
  agent: 'codex',
  paneKey: chatPaneKey(CHAT),
  createdAt: 0
}

it("runs a settled worker's row only while its session is active and still its own", async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-follow-up-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const dispatchId = chatWorker(orchestration, KEPT, 'wt-kept')
  let state: 'working' | 'waiting' | 'done' = 'working'
  const host: BotChatTreeHost = {
    bots: () => [makeTestBot()],
    externalConversations: () => [parentChatLink],
    chatTabs: async () => [],
    statusRows: () => [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tree reads only these fields of a status row.
      {
        paneKey: chatPaneKey(KEPT),
        state,
        receivedAt: 2,
        stateStartedAt: 1
      } as ReturnType<BotChatTreeHost['statusRows']>[number]
    ],
    automations: () => [],
    automationRuns: () => new Map(),
    recordedWorkers: async () => [],
    sessionRecords: async () => null,
    db: () => orchestration,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
  }
  const read = async () => {
    const { chats } = await readBotChatTree(host, { botId: makeTestBot().id })
    return {
      running: chats.flatMap((chat) =>
        chat.running.map((w) => [w.dispatchId, w.state, w.followUp])
      ),
      finished: chats.flatMap((chat) => chat.finished.map((w) => w.dispatchId))
    }
  }

  expect(await read()).toEqual({ running: [[dispatchId, 'running', true]], finished: [] })
  state = 'waiting'
  expect(await read()).toEqual({ running: [[dispatchId, 'needs-you', true]], finished: [] })
  state = 'done'
  expect(await read()).toEqual({ running: [], finished: [dispatchId] })

  // Someone else's later Dispatch owns the session now.
  state = 'working'
  chatWorker(orchestration, KEPT, 'wt-kept', { creator: testOrcaSessionId('other-chat') })
  expect(await read()).toEqual({ running: [], finished: [dispatchId] })
})

it('lists a revived worker once when its /clear successor is also a handed agent', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-clear-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const next = testOrcaSessionId('cleared-successor')
  const dispatchId = chatWorker(orchestration, KEPT, 'wt-kept')
  const records = {
    getRecord: (id: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage walk reads only these fields of a record.
      (id === KEPT
        ? {
            sessionId: id,
            location: {},
            conversationCommand: {
              command: 'clear',
              phase: 'committed',
              replacementSessionId: next
            }
          }
        : { sessionId: id, location: {} }) as never,
    listRecords: () => []
  }
  const host: BotChatTreeHost = {
    bots: () => [makeTestBot()],
    externalConversations: () => [parentChatLink],
    chatTabs: async () => [],
    statusRows: () => [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tree reads only these fields of a status row.
      {
        paneKey: chatPaneKey(next),
        worktreeId: 'wt-kept',
        state: 'working',
        receivedAt: 2,
        prompt: 'Carry on',
        stateStartedAt: 1
      } as ReturnType<BotChatTreeHost['statusRows']>[number]
    ],
    handedWorktreeIds: async () => new Set(['wt-kept']),
    automations: () => [],
    automationRuns: () => new Map(),
    recordedWorkers: async () => [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only the two lookups above.
    sessionRecords: async () => records as never,
    db: () => orchestration,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
  }

  const { chats } = await readBotChatTree(host, { botId: makeTestBot().id })

  expect(chats.flatMap((chat) => chat.running.map((w) => w.dispatchId ?? w.key))).toEqual([
    dispatchId
  ])
})
