import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { openTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-test-harness'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  scaleDirectory,
  scaleRecord
} from '../../agent-session/records/agent-session-scale.test-fixture'
import { conversationRecordReader } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { listBotChats } from './bots-chats'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

const BOTS = 21
const RECORDS = 28_000
const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

// Guards #63335: a bot's chats came from a full record scan per bot and two party queries per chat.
describe('bots.chats at fleet scale', () => {
  // Seeds and scans 28,000 real records twice, slower than the default on CI runners.
  it('lists the same rows from the workspace index and one party query per bot', async () => {
    const root = await scaleDirectory()
    const bots = Array.from({ length: BOTS }, (_, i) => ({
      folderWorkspaceId: `home-${i}`,
      chatSessionId: id(i),
      shares: []
    }))
    // Most chats live in a bot home, the rest across other workspaces; few have tabs, so most are
    // closed. Timestamps repeat, so ties keep the store's listing order.
    const records = Array.from({ length: RECORDS }, (_, i) => {
      const record = scaleRecord(
        id(i),
        i % 5 < 3 ? folderWorkspaceKey(`home-${i % BOTS}`) : `workspace-${i % 1900}`
      )
      return { ...record, updatedAt: record.updatedAt + (i % 7) }
    })
    // A /clear lineage, listed by its root; the predecessor was cleared into the record after it.
    records[65] = {
      ...records[65]!,
      conversationCommand: {
        command: 'clear' as const,
        phase: 'committed' as const,
        state: 'completed' as const,
        replacementSessionId: id(86),
        operationId: 'clear-65',
        callerKey: 'test'
      }
    }
    await seedTestAgentSessionRecordStore(root, {
      records,
      sessionTabs: records
        .filter((_, i) => i % 50 === 0 || i === 86 || i === 107)
        .map(({ sessionId }) => ({ tabId: `tab-${sessionId}`, sessionId }))
    })
    // A record this build cannot read, still listed from its observation fields.
    await withTestAgentSessionDatabase(root, (db) =>
      db
        .prepare(
          "UPDATE agent_session_records SET record_json = json_set(record_json, '$.lease.minimumNextFence', -1) WHERE session_id = ?"
        )
        .run(id(170))
    )
    const hostStore = await openTestAgentSessionRecordStore(root)
    // As in the app: the party resolver reads /clear roots through the installed host's store.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only deps.store.
    setStructuredAgentSessionHost({
      deps: { store: hostStore }
    } as unknown as StructuredAgentSessionHost)
    const store = conversationRecordReader(hostStore)
    const db = new OrchestrationDb(join(root, 'orchestration.db'))
    // A worker a Dispatch recorded whose identity this host no longer has.
    const worker = testOrcaSessionId(id(107))
    db.createDispatchContext({
      taskId: db.createTask({ runId: 'run_legacy_local', spec: 'work' }).id,
      assigneeHandle: mintStructuredWorkerHandle(),
      assigneePaneKey: mintStructuredWorkerPaneKey(worker),
      processIncarnation: structuredWorkerProcessIncarnation(worker),
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    try {
      const runs = { botOfLook: () => null, botOfTidyUp: () => null }
      const fullListings = vi.spyOn(store, 'listRecords')
      const prepares = vi.spyOn(db.db, 'prepare')

      const indexed = bots.map((bot) => listBotChats(store, db, bot, id(86), runs))
      expect(fullListings).not.toHaveBeenCalled()
      expect(prepares).toHaveBeenCalledTimes(BOTS)

      // The full scan with a point lookup per chat, as before the index and the batch.
      vi.spyOn(db, 'readSessionPartyRows').mockReturnValue([])
      const scanned = { ...store, listRecordsInWorkspace: undefined }
      expect(indexed).toEqual(bots.map((bot) => listBotChats(scanned, db, bot, id(86), runs)))
      const rows = indexed.flat()
      expect(new Set(rows.map((row) => row.reason))).toEqual(
        new Set([undefined, 'ended', 'unverifiable'])
      )
      expect(rows.find((row) => row.self)?.id).toBe(id(65))
      expect(rows.some((row) => row.id === id(170))).toBe(true)
    } finally {
      db.close()
    }
  }, 120_000)
})
