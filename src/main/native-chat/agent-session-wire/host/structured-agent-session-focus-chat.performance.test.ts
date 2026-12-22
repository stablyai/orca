// Guards PR #69798: focusing a warm idle Claude chat must not issue record-store or journal reads.
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { ClaudeStructuredSessionAdapter } from '../../../claude/structured/claude-structured-session-adapter'
import { JournalSqlReaderPool } from '../../agent-session-journal/journal-sql-reader-pool'
import { scaleRecord } from '../../../runtime/agent-session/records/agent-session-scale.test-fixture'
import { seedTestAgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import SyncDatabase from '../../../sqlite/sync-database'
import { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createStructuredAgentSessionLogger } from './structured-agent-session-logger'
import { StructuredAgentSessionHost } from './structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  resetHostTestOperationIds
} from './testing/structured-agent-session-host-test-data.test-fixture'
import {
  acceptedDispatch,
  REST_TEST_CALLER,
  restTestSend
} from './testing/structured-agent-session-rest-test-rig.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function seedWarmIdleClaudeChat(size: number, io: ReturnType<typeof countIo>) {
  resetHostTestOperationIds()
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'orca-focus-chat-io-')))
  const stateDir = join(root, 'state')
  const claudeConfigDir = join(root, 'claude-config')
  fs.mkdirSync(stateDir, { recursive: true })
  fs.mkdirSync(claudeConfigDir, { recursive: true })

  await seedTestAgentSessionRecordStore(stateDir, {
    records: Array.from({ length: size }, (_, i) => scaleRecord(`fleet-${i}`))
  })
  const store = await openTestAgentSessionRecordStore(stateDir)
  const journalDatabase = await openTestAgentSessionDatabase(stateDir)
  io.spy('sql', store, 'listConversations', 'listRecords')

  const claudeAdapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => {
      throw new Error('Unexpected Claude launch')
    }
  })
  const agents = new StructuredAgentRegistry([
    { definition: CLAUDE_STRUCTURED_AGENT, adapter: claudeAdapter }
  ])
  const host = new StructuredAgentSessionHost({
    agents,
    logger: createStructuredAgentSessionLogger(),
    store,
    adapter: {
      open: async () => ({ reportedOptions: { model: '' } }),
      acquire: async ({ fence, spawnToken }) => ({
        acquisitionGeneration: `gen-${fence}`,
        launchAccount: { kind: 'untracked' as const },
        process: { hostId: 'local', pid: 4242, processStartTimeMs: 1_700_000_000_000, spawnToken },
        link: {
          linkId: `link-${fence}`,
          handle: claudeProviderHandle(THREAD, 'leaf-1'),
          origin: store.getRecord(SESSION)?.providerHandleChain.length ? 'resumed' : 'created',
          mintedAtFence: fence,
          observedAt: HOST_TEST_NOW
        }
      }),
      closeSession: async () => true,
      releaseAcquisition: async () => true,
      dispatch: async () => acceptedDispatch(),
      cancelTurn: async () => ({ cancelled: true }),
      answerPrompt: async ({ commit }) => commit(),
      setOption: async () => undefined
    },
    journalDatabase,
    claimKeyId: 'key-1',
    mintSpawnToken: () => 'spawn-a',
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    now: () => HOST_TEST_NOW,
    idleSweep: { intervalMs: 60_000, idleMs: () => null }
  })

  const attached = await host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      provider: 'claude',
      agent: 'claude',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: claudeConfigDir },
      providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
    })
  )
  expect(attached.ok).toBe(true)
  await store.setSessionTabVisibility(SESSION, true)
  const sendInput = restTestSend('hello', attached.ok ? attached.fence : 1)
  const sent = await host.send(REST_TEST_CALLER, sendInput)
  expect(sent.ok).toBe(true)
  await host.waitForSendSettlement(SESSION, sendInput.envelope.clientOperationId, {
    until: 'dispatched'
  })

  // Wait for the send's delivery loop to park before subscribing so its frame publish settles in setup.
  const deliveryLoop = host.collaboratorsForTests().conversationDelivery.loop
  if (deliveryLoop.isRunning(SESSION)) {
    await deliveryLoop.wake(SESSION)
  }

  // Seed N completed turns in one batch commit so focus guards against full-journal scans without per-row fsyncs.
  const { journal } = await host.conversation(SESSION)
  const seeded = await journal.appendSteps(
    Array.from({ length: size }, (_, index) => {
      const i = index + 1
      const identity = { provider: 'orca' as const, clientMessageId: `turn-${i}` }
      const body = {
        kind: 'turn' as const,
        turnId: `turn-${i}`,
        state: 'completed' as const,
        completedAt: HOST_TEST_NOW + i * 10
      }
      return {
        kind: 'item' as const,
        reservedBytes: Buffer.byteLength(JSON.stringify({ identity, body }), 'utf8') + 512,
        identity,
        body,
        options: { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      }
    })
  )
  expect(seeded.failure).toBeUndefined()
  expect(seeded.outcomes).toHaveLength(size)
  expect(seeded.outcomes.every((outcome) => outcome.kind === 'committed')).toBe(true)
  await host.serialize(SESSION, async () => {})
  await host.drainStatusWrites()

  let reportShown: ((shown: boolean) => void) | undefined
  const snapshotSeen = Promise.withResolvers<void>()
  const unsubscribe = await host.subscribe({
    id: 'focus-viewer',
    sessionId: SESSION,
    liveTextViewer: 'pane-1',
    liveTextShown: false,
    onLiveTextShown: (set) => {
      reportShown = set
    },
    emit: (event) => {
      if (event.type === 'snapshot') {
        snapshotSeen.resolve()
      }
    }
  })
  await snapshotSeen.promise
  await host.serialize(SESSION, async () => {})
  await host.drainStatusWrites()
  // The snapshot is emitted before the subscriber finishes publishing work and live text.
  const { subscribers, sessions } = host.collaboratorsForTests()
  await vi.waitFor(() => expect(subscribers.retention(new Set())).toHaveLength(0), {
    interval: 5,
    timeout: 10_000
  })
  // Appending the seeded turns can make an in-flight activity read retry on the new cursor.
  await sessions.get(SESSION)?.activityRead
  expect(subscribers.subscriberCount(SESSION)).toBe(1)
  expect(host.hasSession(SESSION)).toBe(true)

  return {
    focus: () => {
      expect(host.hasSession(SESSION)).toBe(true)
      expect(reportShown).toBeTypeOf('function')
      reportShown!(true)
    },
    cleanup: async () => {
      unsubscribe()
      await host.flushAllStreamedEvents().catch(() => undefined)
      await host.drainStatusWrites().catch(() => undefined)
      await closeTestAgentSessionDatabase(stateDir)
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

it('focusing a warm idle Claude chat does zero fs, RPC, or SQLite reads at N and 10N saved chats and turns (#69798)', async () => {
  const io = countIo()
  io.spy('rpc', RpcDispatcher.prototype, 'dispatch')
  io.spy('sql', SyncDatabase.prototype, 'prepare', 'exec')
  io.spy('sql', JournalSqlReaderPool.prototype, 'point', 'database', 'domainHistoryFrame')
  try {
    await expectIoAtScale(
      (size) => seedWarmIdleClaudeChat(size, io),
      async ({ focus }) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        try {
          focus()
          await vi.advanceTimersByTimeAsync(500)
        } finally {
          vi.useRealTimers()
        }
      },
      { n: 10, ceiling: { fs: 0, rpc: 0, sql: 0 }, io, cleanup: (s) => s.cleanup() }
    )
  } finally {
    io.restore()
  }
})
