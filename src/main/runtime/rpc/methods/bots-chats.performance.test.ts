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
import { botChatsSummary, listBotChats } from './bots-chats'
import { BOT_METHODS } from './bots'
import { RpcDispatcher } from '../dispatcher'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { runtimeTidyUpRunner } from '../../../bots/bot-memory-tidy-up-runtime'
import { botTurns } from '../../../bots/bot-automation-sessions'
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
      const runs = { botOfLook: () => null, botOfReplyOnly: () => null }
      const fullListings = vi.spyOn(store, 'listRecords')
      const prepares = vi.spyOn(db.db, 'prepare')

      const indexed = bots.map((bot) => listBotChats(store, db, bot, id(86), runs))
      expect(fullListings).not.toHaveBeenCalled()
      expect(prepares).toHaveBeenCalledTimes(BOTS)

      // The full scan with a point lookup per chat, as before the index and the batch.
      const partySpy = vi.spyOn(db, 'readSessionPartyRows').mockReturnValue([])
      const scanned = { ...store, listRecordsInWorkspace: undefined }
      expect(indexed).toEqual(bots.map((bot) => listBotChats(scanned, db, bot, id(86), runs)))
      partySpy.mockRestore()
      const rows = indexed.flat()
      expect(new Set(rows.map((row) => row.reason))).toEqual(new Set([undefined, 'ended']))
      expect(rows.find((row) => row.self)?.id).toBe(id(65))
      expect(rows.some((row) => row.id === id(170))).toBe(true)
      expect(rows.some((row) => row.id === worker)).toBe(false)

      // Guards #63414: tidy-up busy check and bots.roster share the workspace index, bots.roster
      // ensures the chat host once (including on failure) and yields between bots.
      const fullHostListings = vi.spyOn(hostStore, 'listConversations')
      const fullBots = bots.map((bot, i) =>
        makeTestBot({
          id: `bot-${i}`,
          name: `Bot ${i}`,
          folderWorkspaceId: bot.folderWorkspaceId,
          chatSessionId: bot.chatSessionId,
          agent: 'codex'
        })
      )
      const runtime = new OrcaRuntimeService(null)
      runtime.setOrchestrationDb(db)
      const ensureHost = vi
        .spyOn(runtime, 'ensureStructuredAgentSessionHost')
        .mockResolvedValue(undefined)
      vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
      const list = vi.spyOn(runtime.bots, 'list').mockReturnValue(fullBots)
      vi.spyOn(runtime.bots, 'roster').mockResolvedValue(
        fullBots.map((bot) => ({
          id: bot.id,
          name: bot.name,
          agent: bot.agent,
          paused: bot.paused,
          specialty: null,
          linked: []
        }))
      )
      const runningSpy = vi.spyOn(botTurns, 'running').mockImplementation((sid) => sid === id(2))
      let pumpTimer: ReturnType<typeof setTimeout> | undefined
      try {
        const tidyUp = runtimeTidyUpRunner(runtime)
        expect(tidyUp.tidyNow('bot-2')).toEqual({ refused: 'busy' })
        expect(fullHostListings).not.toHaveBeenCalled()

        let interleavedTurns = 0
        let rosterDone = false
        const pump = () => {
          interleavedTurns += 1
          if (!rosterDone) {
            pumpTimer = setTimeout(pump, 0)
          }
        }
        pumpTimer = setTimeout(pump, 0)
        const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
        list.mockClear()
        const descriptions = (requestId: string) =>
          dispatcher.dispatch(
            {
              id: requestId,
              authToken: 'local',
              method: 'bots.roster',
              params: { withoutChats: true }
            },
            { caller: { kind: 'desktop' } }
          )
        const replies = await Promise.all([descriptions('first'), descriptions('second')])
        for (const reply of replies) {
          expect(reply.ok ? reply.result : null).toEqual({ bots: await runtime.bots.roster() })
        }
        expect(list).not.toHaveBeenCalled()
        expect(ensureHost).not.toHaveBeenCalled()

        const rosterRes = await dispatcher.dispatch(
          {
            id: 'roster',
            authToken: 'local',
            method: 'bots.roster',
            params: { callerSessionId: id(86) }
          },
          { caller: { kind: 'desktop' } }
        )
        rosterDone = true
        clearTimeout(pumpTimer)
        expect(rosterRes.ok).toBe(true)
        expect(fullHostListings).not.toHaveBeenCalled()
        expect(ensureHost).toHaveBeenCalledTimes(1)
        expect(interleavedTurns).toBeGreaterThanOrEqual(BOTS)
        const expectedBots = fullBots.map((bot, i) => ({
          id: bot.id,
          name: bot.name,
          agent: bot.agent,
          paused: bot.paused,
          specialty: null,
          linked: [],
          chats: botChatsSummary(indexed[i]!.filter((row) => !row.closed)),
          ...(i === 2 ? { self: true } : {})
        }))
        expect(rosterRes.ok ? rosterRes.result : null).toEqual({ bots: expectedBots })

        ensureHost.mockClear()
        ensureHost.mockRejectedValue(new Error('install_failed'))
        const failedHostRes = await dispatcher.dispatch(
          { id: 'roster-fail', authToken: 'local', method: 'bots.roster', params: {} },
          { caller: { kind: 'desktop' } }
        )
        expect(failedHostRes.ok).toBe(true)
        expect(ensureHost).toHaveBeenCalledTimes(1)
      } finally {
        clearTimeout(pumpTimer)
        runningSpy.mockRestore()
      }
    } finally {
      setStructuredAgentSessionHost(null)
      db.close()
    }
  }, 120_000)
})
