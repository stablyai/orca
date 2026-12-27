// Guards PR #69783 and PR #69049: opening a saved Codex chat must not walk the sessions directory tree.
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import { codexProviderHandleLink } from '../../../codex/structured/acquisition/codex-structured-owner-identity'
import * as homes from '../../../codex/configuration/homes/codex-home-paths'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { CodexStructuredSessionAdapter } from '../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import * as foreignReads from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
// Preload lazy import in structured-agent-session-conversation-open so module load is not counted as fs I/O.
import '../../../github/pr-watch/pr-event-delivery'
import { JournalSqlReaderPool } from '../../agent-session-journal/journal-sql-reader-pool'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import SyncDatabase from '../../../sqlite/sync-database'
import { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import {
  NOW,
  record as makeRecord
} from '../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { openStructuredAgentSessionConversationJournal } from './structured-agent-session-conversation-open'
import { StructuredAgentSessionHost } from './structured-agent-session-host'
import { recordingStructuredAgentSessionLogger } from './testing/structured-agent-session-logger.test-fixture'

const TARGET_ID = '11111111-2222-3333-4444-000000000001'
const IDLE_SESSION_ID = 'chat-open-idle'
const GONE_SESSION_ID = 'chat-open-gone'
const otherId = (n: number) => `11111111-2222-3333-4444-${String(n + 100).padStart(12, '0')}`

type SeededSize = {
  root: string
  stateDir: string
  codexHome: string
  store: Awaited<ReturnType<typeof openTestAgentSessionRecordStore>>
  journalDatabase: Awaited<ReturnType<typeof openTestAgentSessionDatabase>>
}

const seededBySize = new Map<number, SeededSize>()

async function createSeededSize(size: number): Promise<SeededSize> {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'orca-open-chat-io-')))
  const stateDir = join(root, 'state')
  const codexHome = join(root, 'codex-home')
  fs.mkdirSync(stateDir, { recursive: true })
  fs.mkdirSync(codexHome, { recursive: true })
  for (let i = 0; i < size; i++) {
    const month = String(Math.floor(i / 28) + 1).padStart(2, '0')
    const day = String((i % 28) + 1).padStart(2, '0')
    const dir = join(codexHome, 'sessions', '2025', month, day)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, `rollout-2025-${month}-${day}T00-00-00-${otherId(i)}.jsonl`), '')
  }

  const makeSaved = (sessionId: string, withRunningTurn: boolean) => {
    const link = codexProviderHandleLink({
      threadId: TARGET_ID,
      fence: 1,
      resumed: false,
      observedAt: NOW
    })
    const base = makeRecord({ chain: [link] })
    return {
      ...base,
      sessionId,
      accountHome: { variable: 'CODEX_HOME' as const, path: codexHome },
      launchedAccount: {
        fence: 1,
        accountHome: { variable: 'CODEX_HOME' as const, path: codexHome },
        route: 'unknown' as const
      },
      lease: {
        ...base.lease,
        sessionId,
        claimStatus: 'released' as const,
        ownerProcess: null,
        deathEvidence: withRunningTurn
          ? {
              kind: 'exit-observed' as const,
              detail: 'SIGTERM',
              observedAt: NOW + 8_000,
              ownerFence: 1
            }
          : null
      }
    }
  }

  const idleSaved = makeSaved(IDLE_SESSION_ID, false)
  const goneSaved = makeSaved(GONE_SESSION_ID, true)
  await seedTestAgentSessionRecordStore(stateDir, { records: [idleSaved, goneSaved] })
  const store = await openTestAgentSessionRecordStore(stateDir)
  const journalDatabase = await openTestAgentSessionDatabase(stateDir)
  const { logger } = recordingStructuredAgentSessionLogger()
  const { session } = await openStructuredAgentSessionConversationJournal(
    { journalDatabase, logger },
    agentSessionConversationView(goneSaved),
    { acquisition: true }
  )
  try {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId: 'turn-1' },
      { kind: 'turn', turnId: 'turn-1', state: 'running', startedAt: NOW },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  } finally {
    await session.journal.close()
  }
  return { root, stateDir, codexHome, store, journalDatabase }
}

beforeAll(async () => {
  const entries = await Promise.all(
    [10, 100].map(async (size) => [size, await createSeededSize(size)] as const)
  )
  for (const [size, entry] of entries) {
    seededBySize.set(size, entry)
  }
})

afterAll(async () => {
  await Promise.all(
    [...seededBySize.values()].map(async (entry) => {
      await closeTestAgentSessionDatabase(entry.stateDir)
      fs.rmSync(entry.root, { recursive: true, force: true })
    })
  )
  seededBySize.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function seedCodexOpen(size: number, withRunningTurn: boolean, io: ReturnType<typeof countIo>) {
  const seeded = seededBySize.get(size)
  if (!seeded) {
    throw new Error(`Missing seeded fixture for size ${size}`)
  }
  const { codexHome, store, journalDatabase } = seeded
  const sessionId = withRunningTurn ? GONE_SESSION_ID : IDLE_SESSION_ID
  const { logger } = recordingStructuredAgentSessionLogger()
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => {
      throw new Error('Unexpected Codex launch')
    }
  })
  const agents = new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }])
  const host = new StructuredAgentSessionHost({
    agents,
    checkpointFolder: (_location, folder) => folder,
    logger,
    store,
    adapter,
    journalDatabase,
    claimKeyId: 'key-1',
    mintSpawnToken: () => 'spawn-1',
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    now: () => NOW + 10_000,
    idleSweep: { intervalMs: 60_000, idleMs: () => null }
  })
  const readSpy = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockImplementation(io.wrap('sql', async () => ({ status: 'absent' as const })))
  const managedSpy = vi.spyOn(homes, 'resolveOrcaManagedCodexHomePath').mockReturnValue(codexHome)
  const systemSpy = vi.spyOn(homes, 'getSystemCodexHomePath').mockReturnValue(codexHome)
  const statusPublished = Promise.withResolvers<void>()
  const unsubStatus = host.subscribeStatus({
    id: 'open-chat-status',
    emit: (event) => {
      if (event.type === 'status' && event.session.sessionId === sessionId) {
        statusPublished.resolve()
      }
    }
  })

  return {
    host,
    sessionId,
    statusPublished: statusPublished.promise,
    cleanup: async () => {
      unsubStatus()
      readSpy.mockRestore()
      managedSpy.mockRestore()
      systemSpy.mockRestore()
      await host.flushAllStreamedEvents().catch(() => undefined)
    }
  }
}

function openIo() {
  const io = countIo()
  io.spy('rpc', RpcDispatcher.prototype, 'dispatch')
  io.spy('sql', SyncDatabase.prototype, 'prepare', 'exec')
  io.spy('sql', JournalSqlReaderPool.prototype, 'point', 'database', 'domainHistoryFrame')
  return io
}

it('opening an idle Codex chat does zero filesystem reads at N and 10N dated session directories (#69783)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW + 10_000 })
  const io = openIo()
  try {
    await expectIoAtScale(
      (size) => seedCodexOpen(size, false, io),
      async ({ host, sessionId, statusPublished }) => {
        const revealed = await host.reads.revealSession(sessionId)
        expect(revealed.readable).toBe(true)
        await statusPublished
        await vi.advanceTimersByTimeAsync(500)
      },
      { n: 10, ceiling: { fs: 0, rpc: 0, sql: 8 }, io, cleanup: (s) => s.cleanup() }
    )
  } finally {
    io.restore()
  }
})

it('opening a Codex chat with a gone running turn does zero filesystem reads at N and 10N dated session directories (#69049)', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW + 10_000 })
  const io = openIo()
  try {
    await expectIoAtScale(
      (size) => seedCodexOpen(size, true, io),
      async ({ host, sessionId, statusPublished }) => {
        const revealed = await host.reads.revealSession(sessionId)
        expect(revealed.readable).toBe(true)
        await statusPublished
      },
      { n: 10, ceiling: { fs: 0, rpc: 0, sql: 10 }, io, cleanup: (s) => s.cleanup() }
    )
  } finally {
    io.restore()
  }
})
