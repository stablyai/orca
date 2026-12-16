import * as fs from 'node:fs'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { ForeignSqliteReaderClient } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-client'
import { handleForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-dispatch'
import type { ForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import * as foreignReads from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { journalDomainDatabasePath } from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { openStructuredAgentSessionConversationJournal } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { createUnopenedRootRecovery } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-unopened-root-recovery'
import {
  NOW,
  record
} from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import * as discovery from '../../../native-chat/session-file-resolver'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import SyncDatabase from '../../../sqlite/sync-database'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import * as homes from '../../configuration/homes/codex-home-paths'
import { codexProviderHandleLink } from '../acquisition/codex-structured-owner-identity'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'

const tails = vi.hoisted(() => {
  const paths: string[] = []
  return { paths, bytes: 0 }
})

vi.mock('node:fs', { spy: true })
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof files>()
  return {
    ...actual,
    async open(...args: Parameters<typeof files.open>) {
      const handle = await actual.open(...args)
      const [path] = args
      if (typeof path === 'string' && path.endsWith('.jsonl')) {
        tails.paths.push(path)
        handle.read = new Proxy(handle.read, {
          apply(read, _thisArg, readArgs) {
            tails.bytes += Number(readArgs[2])
            return Reflect.apply(read, handle, readArgs)
          }
        })
      }
      return handle
    },
    lstat: vi.fn(actual.lstat),
    opendir: vi.fn(actual.opendir),
    readdir: vi.fn(actual.readdir)
  }
})

const id = (n: number) => `11111111-2222-3333-4444-${String(n).padStart(12, '0')}`
const suffix = (n: number) => `2023/11/14/rollout-2023-11-14T22-13-20-${id(n)}.jsonl`
const failedAt = NOW + 5_000
const resetsAt = NOW + 60_000
const bytesPerTail = 262_144

function rollout(turnId: string): string {
  return [
    'x'.repeat(bytesPerTail),
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(NOW).toISOString(),
      payload: {
        type: 'token_count',
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: 100, resets_at: resetsAt / 1000 }
        }
      }
    }),
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(failedAt).toISOString(),
      payload: {
        type: 'task_complete',
        turn_id: turnId,
        error: { codex_error_info: 'usage_limit_exceeded', message: 'Quota hit' }
      }
    })
  ].join('\n')
}

// #69049 / STA-29266: restarting chats must not revisit the account's history tree.
it('recovers ten roots with indexed reads and zero directory listings across 5,010 dated rollouts', async ({
  onTestFinished
}) => {
  const temp = fs.mkdtempSync(join(tmpdir(), 'orca-codex-gone-perf-'))
  const state = join(temp, 'journal')
  onTestFinished(async () => {
    await closeTestAgentSessionDatabase(state)
    fs.rmSync(temp, { recursive: true, force: true })
  })
  const [launched, selected, managed, system] = ['launched', 'selected', 'managed', 'system'].map(
    (name) => join(temp, name)
  )
  for (const home of [launched, selected, managed, system]) {
    fs.mkdirSync(join(home, 'sessions', '2023', '11', '14'), { recursive: true })
    const db = new SyncDatabase(join(home, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
      if (home === system) {
        db.exec('BEGIN')
        const insert = db.prepare('INSERT INTO threads VALUES (?, ?)')
        for (let n = 1; n <= 5_010; n++) {
          const physical = suffix(n)
          insert.run(id(n), join(temp, 'previous-home', 'sessions', physical))
          fs.writeFileSync(join(home, 'sessions', physical), n > 5_000 ? rollout(`turn-${n}`) : '')
        }
        db.exec('COMMIT')
        const plan = db
          .prepare('EXPLAIN QUERY PLAN SELECT rollout_path FROM threads WHERE id = ? LIMIT 1')
          .all(id(5_001))
        expect(plan.map(({ detail }) => detail)).toEqual([
          'SEARCH threads USING INDEX sqlite_autoindex_threads_1 (id=?)'
        ])
      }
    } finally {
      db.close()
    }
  }

  const journalDatabase = await openTestAgentSessionDatabase(state)
  const { logger } = recordingStructuredAgentSessionLogger()
  const views = new Map<string, ReturnType<typeof agentSessionConversationView>>()
  const oldHome = { variable: 'CODEX_HOME' as const, path: launched }
  const launchAccount = { fence: 1, accountHome: oldHome, route: 'unknown' as const }
  const seed = async (n: number, kind: 'normal' | 'idle' | 'helper' | 'command' | 'invalid') => {
    const base = record({
      chain: [
        codexProviderHandleLink({
          threadId: kind === 'invalid' ? 'invalid' : id(n),
          fence: 1,
          resumed: false,
          observedAt: NOW
        })
      ]
    })
    const sessionId = `chat-${n}`
    const saved = {
      ...base,
      sessionId,
      accountHome: { variable: 'CODEX_HOME' as const, path: selected },
      launchedAccount: launchAccount,
      lease: {
        ...base.lease,
        sessionId,
        deathEvidence: {
          kind: 'exit-observed',
          detail: 'SIGTERM',
          observedAt: NOW + 8_000,
          ownerFence: 1
        } as const
      }
    }
    const db = new SyncDatabase(journalDomainDatabasePath(state))
    try {
      db.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run(
        sessionId,
        JSON.stringify(saved)
      )
    } finally {
      db.close()
    }
    const view = agentSessionConversationView(saved)
    views.set(sessionId, view)
    const { session } = await openStructuredAgentSessionConversationJournal(
      { journalDatabase, logger },
      view,
      { acquisition: true }
    )
    try {
      if (kind !== 'idle' && kind !== 'helper') {
        await session.journal.appendItem(
          { provider: 'orca', clientMessageId: 'root' },
          {
            kind: 'turn',
            turnId: kind === 'command' ? 'compact:command' : `turn-${n}`,
            state: 'running',
            startedAt: NOW
          },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      }
      if (n === 5_001 || kind === 'helper') {
        await session.journal.appendItem(
          { provider: 'orca', clientMessageId: 'helper' },
          { kind: 'turn', turnId: 'helper', state: 'running', startedAt: NOW + 1 },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE, agentId: 'helper' }
        )
      }
    } finally {
      await session.journal.close()
    }
    return sessionId
  }
  const roots: string[] = []
  for (let n = 5_001; n <= 5_010; n++) {
    roots.push(await seed(n, 'normal'))
  }
  const miss = await seed(5_011, 'normal')
  const skipped = [
    await seed(5_012, 'idle'),
    await seed(5_013, 'helper'),
    await seed(5_014, 'command'),
    await seed(5_015, 'invalid')
  ]

  const store = {
    getConversation: (sessionId: string) => views.get(sessionId) ?? null,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    isSessionTabVisible: (sessionId: string) => views.has(sessionId),
    isSessionInBackground: () => false,
    listVisibleSessionIds: () => [...views.keys()],
    listBackgroundSessionIds: () => []
  }
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => {
      throw new Error('Unexpected Codex launch')
    }
  })
  const agents = new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }])
  const recovered: string[] = []
  const recovery = createUnopenedRootRecovery({
    openDeps: { journalDatabase, logger, store, agents },
    store,
    sessions: new Map(),
    serialize: (_id, work) => work(),
    reconcileLeases: async () => true,
    onRecovered: (sessionId) => {
      recovered.push(sessionId)
    },
    logger
  })
  const requests: Extract<ForeignSqliteReaderRequest, { kind: 'codexGoneRunRollout' }>[] = []
  const worker = inProcessWorker<ForeignSqliteReaderRequest>((request) => {
    if (request.kind === 'codexGoneRunRollout') {
      requests.push(request)
    }
    return handleForeignSqliteReaderRequest(request)
  })
  const client = new ForeignSqliteReaderClient({ workerFactory: worker.factory })
  const listings = [
    vi.spyOn(fs, 'readdir'),
    vi.spyOn(fs, 'readdirSync'),
    vi.spyOn(fs, 'opendir'),
    vi.spyOn(fs, 'opendirSync'),
    vi.spyOn(files, 'readdir'),
    vi.spyOn(files, 'opendir')
  ]
  const scanner = vi.spyOn(discovery, 'resolveSessionFilePath')
  const seek = vi.spyOn(SyncDatabase.prototype, 'prepare')
  const entries = vi.spyOn(files, 'lstat')
  using _read = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockImplementation((codexHomePath, _env, threadId) =>
      client.readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv: null, threadId })
    )
  using _managed = vi.spyOn(homes, 'resolveOrcaManagedCodexHomePath').mockReturnValue(managed)
  using _system = vi.spyOn(homes, 'getSystemCodexHomePath').mockReturnValue(system)
  const listingCount = () => listings.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
  const seeks = () =>
    seek.mock.calls.filter(
      ([sql]) => sql === 'SELECT rollout_path FROM threads WHERE id = ? LIMIT 1'
    ).length
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    await recovery.recoverNow(roots)
    expect(listingCount()).toBe(0)
    expect(scanner).not.toHaveBeenCalled()
    expect(requests).toHaveLength(40)
    expect(seeks()).toBe(40)
    expect(tails.bytes).toBe(10 * bytesPerTail)
    expect(tails.paths.toSorted()).toEqual(
      roots.map((_, i) => join(system, 'sessions', suffix(5_001 + i)))
    )
    for (const sessionId of roots) {
      expect(
        await journalSqlReads(journalDatabase.readers, sessionId).usageLimitCut()
      ).toMatchObject({
        turnEndedAt: failedAt,
        resetsAt,
        launchAccount
      })
    }

    const physicalProbes = entries.mock.calls.length
    await recovery.recoverNow(roots)
    expect(requests).toHaveLength(40)
    expect(entries.mock.calls).toHaveLength(physicalProbes)
    expect(recovered.toSorted()).toEqual(roots)

    await recovery.recoverNow([miss, ...skipped])
    expect(requests).toHaveLength(44)
    expect(seeks()).toBe(44)
    expect(listingCount()).toBe(0)
    expect(scanner).not.toHaveBeenCalled()
    expect(tails.paths).toHaveLength(10)
    expect(tails.bytes).toBe(10 * bytesPerTail)
    expect(await journalSqlReads(journalDatabase.readers, miss).usageLimitCut()).toBeNull()
  } finally {
    recovery.dispose()
    client.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})
