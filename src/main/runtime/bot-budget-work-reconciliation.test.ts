import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaRuntimeService } from './orca-runtime'
import { reconcileBotBudgetUnsupportedWork } from './bot-budget-work-reconciliation'
import { OrchestrationDb } from './orchestration/db/orchestration-db'
import { orchestrationReader } from './orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from './orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from './orchestration/db/reader-worker/orchestration-reader-protocol'
import { openRemoteRunLink } from './orchestration/db/remote-owned/remote-run-links'
import {
  releaseRemotePlacement,
  reserveRemotePlacement
} from './orchestration/db/remote-owned/remote-placements'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from './agent-session/records/agent-session-record-store-test-harness'

let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'budget-reconciliation-'))
  const path = join(directory, 'orchestration.db')
  db = new OrchestrationDb(path)
  // The thread boundary without the thread: the reader's own read-only connection.
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = { id: 1, path, read, args } as OrchestrationReaderRequest
    const response = structuredClone(handleOrchestrationRead(request))
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
    return response.value as never
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  closeOrchestrationReader()
  db.close()
  await closeTestAgentSessionDatabase(directory)
  rmSync(directory, { recursive: true, force: true })
})

it('charges a remote start until it is refused, and never one refused while its owner was looked up', async () => {
  const store = await openTestAgentSessionRecordStore(directory)
  const run = db.runs.createRun({
    objective: 'remote budget',
    coordinatorHandle: 'coordinator',
    coordinatorPaneKey: null
  })
  const link = openRemoteRunLink(db, run.id, {
    environmentId: 'env',
    name: 'server',
    peerFingerprint: 'peer'
  })
  const reserve = (taskId: string) => {
    const { sendAttempt } = reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: 'request',
      creator: { kind: 'system' },
      create: { spec: 'work' }
    })
    db.db
      .prepare("UPDATE remote_placements SET creator_orca_session_id='bot-chat' WHERE task_id=?")
      .run(taskId)
    return () =>
      releaseRemotePlacement(db, {
        taskId,
        requestKey: 'request',
        conversationId: link.conversation_id,
        sendAttempt
      })
  }
  const owners = vi.spyOn(store.botBudgets, 'owners').mockResolvedValue(['bot'])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no workspaces, reconciliation reads only these members.
  const runtime = {
    openAgentSessionRecordStore: async () => store,
    parts: { orchestration: { getExistingOrchestrationDbForReceipts: () => db } },
    bots: { list: () => [{ id: 'bot' }] },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    requireStore: () => ({ getAllWorktreeMeta: () => ({}) })
  } as unknown as OrcaRuntimeService

  const refuseFirst = reserve('first')
  await reconcileBotBudgetUnsupportedWork(runtime, 'bot')
  expect(await store.botBudgets.activeSources('bot')).toHaveLength(1)
  refuseFirst()
  await reconcileBotBudgetUnsupportedWork(runtime, 'bot')
  expect(await store.botBudgets.activeSources('bot')).toEqual([])

  const refuseSecond = reserve('second')
  owners.mockImplementation(async () => {
    refuseSecond()
    return ['bot']
  })
  await reconcileBotBudgetUnsupportedWork(runtime, 'bot')
  expect(await store.botBudgets.activeSources('bot')).toEqual([])
})
