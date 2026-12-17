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
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams
} from './testing/structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  restTestSend
} from './testing/structured-agent-session-rest-test-rig.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function seedWarmIdleClaudeChat(size: number, io: ReturnType<typeof countIo>) {
  const claudeConfigDir = fs.realpathSync.native(
    fs.mkdtempSync(join(tmpdir(), 'orca-focus-chat-io-'))
  )
  const claudeAdapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => {
      throw new Error('Unexpected Claude launch')
    }
  })
  const agents = new StructuredAgentRegistry([
    { definition: CLAUDE_STRUCTURED_AGENT, adapter: claudeAdapter }
  ])
  const rig = await createRestTestRig({
    agents,
    idleSweep: { intervalMs: 60_000, idleMs: () => null }
  })
  await seedTestAgentSessionRecordStore(rig.root, {
    records: Array.from({ length: size }, (_, i) => scaleRecord(`fleet-${i}`))
  })
  await rig.restart({ agents, idleSweep: { intervalMs: 60_000, idleMs: () => null } })
  io.spy('sql', rig.store, 'listConversations', 'listRecords')

  rig.adapter.acquire.mockImplementation(async ({ fence, spawnToken }) => ({
    acquisitionGeneration: `gen-${fence}`,
    launchAccount: { kind: 'untracked' as const },
    process: { hostId: 'local', pid: 4242, processStartTimeMs: 1_700_000_000_000, spawnToken },
    link: {
      linkId: `link-${fence}`,
      handle: claudeProviderHandle(THREAD, 'leaf-1'),
      origin: rig.store.getRecord(SESSION)?.providerHandleChain.length ? 'resumed' : 'created',
      mintedAtFence: fence,
      observedAt: rig.clock.now
    }
  }))
  const attached = await rig.host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      provider: 'claude',
      agent: 'claude',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: claudeConfigDir },
      providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
    })
  )
  expect(attached.ok).toBe(true)
  await rig.store.setSessionTabVisibility(SESSION, true)
  const sendInput = restTestSend('hello', attached.ok ? attached.fence : 1)
  const sent = await rig.host.send(REST_TEST_CALLER, sendInput)
  expect(sent.ok).toBe(true)
  await rig.host.waitForSendSettlement(SESSION, sendInput.envelope.clientOperationId, {
    until: 'dispatched'
  })

  // Seed N completed turns in this chat's journal so focus also guards against full-journal scans.
  const { journal } = await rig.host.conversation(SESSION)
  for (let i = 1; i <= size; i++) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `turn-${i}` },
      {
        kind: 'turn',
        turnId: `turn-${i}`,
        state: 'completed',
        completedAt: rig.clock.now + i * 10
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }

  let reportShown: ((shown: boolean) => void) | undefined
  let sawSnapshot = false
  const unsubscribe = await rig.host.subscribe({
    id: 'focus-viewer',
    sessionId: SESSION,
    liveTextViewer: 'pane-1',
    liveTextShown: false,
    onLiveTextShown: (set) => {
      reportShown = set
    },
    emit: (event) => {
      if (event.type === 'snapshot') {
        sawSnapshot = true
      }
    }
  })
  await vi.waitFor(() => expect(sawSnapshot).toBe(true))
  await rig.host.drainStatusWrites()

  return {
    focus: () => {
      expect(reportShown).toBeTypeOf('function')
      reportShown!(true)
    },
    cleanup: async () => {
      unsubscribe()
      await rig.dispose()
      fs.rmSync(claudeConfigDir, { recursive: true, force: true })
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
