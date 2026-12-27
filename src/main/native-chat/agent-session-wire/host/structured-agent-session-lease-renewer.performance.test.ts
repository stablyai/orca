import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionLastTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { StructuredAgentSessionLeaseRenewer } from './structured-agent-session-lease-renewer'

const START = 1_700_000_000_000
let directory: string
let operations = 0

async function startChat(
  store: AgentSessionRecordStore,
  sessionId: string,
  state?: AgentSessionLastTurn['state']
): Promise<void> {
  const { record } = await store.reserveOwner({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder-1',
      workspaceKind: 'folder'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: `spawn-${sessionId}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${START}-${String(++operations).padStart(32, '0')}`,
      fingerprint: sessionId
    },
    now: START
  })
  const fence = record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: {
      hostId: 'local',
      pid: 4242,
      processStartTimeMs: 1_000,
      spawnToken: `spawn-${sessionId}`
    },
    now: START
  })
  await store.proveOwner({
    sessionId,
    fence,
    link: {
      linkId: `link-${sessionId}`,
      handle: claudeProviderHandle(`provider-${sessionId}`, null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: START
    },
    launchAccount: { kind: 'untracked' },
    now: START
  })
  if (state) {
    await store.updateRecord(sessionId, { kind: 'last-turn', lastTurn: { state, at: START } })
  }
}

afterEach(async () => {
  vi.useRealTimers()
  await closeTestAgentSessionRecordStores()
  await rm(directory, { recursive: true, force: true })
})

// Issue #64911: every live chat's record was rewritten every 10 s, whether or not it was working.
it('renews 40 settled chats in one commit a minute, and running or unknown chats every 10 s', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: START })
  directory = await mkdtemp(join(tmpdir(), 'orca-lease-renewal-'))
  const store = await openTestAgentSessionRecordStore(directory)
  await startChat(store, 'chat-running', 'open')
  await startChat(store, 'chat-exited', 'open')
  await startChat(store, 'chat-unknown')
  for (let index = 0; index < 40; index++) {
    await startChat(store, `chat-settled-${index}`, 'settled')
  }
  const commits: number[] = []
  store.onRecordsChanged((sessionIds) => commits.push(sessionIds.length))
  const renewer = new StructuredAgentSessionLeaseRenewer({
    store,
    probe: async () => ({ outcome: 'pid-absent' }),
    holdsLiveChild: (id) => id !== 'chat-exited',
    hasExitedChild: (id) => id === 'chat-exited',
    now: Date.now,
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  renewer.start()

  const renewedAfter: number[][] = []
  for (let tick = 0; tick < 7; tick++) {
    vi.advanceTimersByTime(10_000)
    await renewer.renewNow()
    renewedAfter.push(
      ['chat-running', 'chat-unknown', 'chat-settled-0', 'chat-settled-39'].map(
        (id) => store.requireWritableRecord(id).lease.lastRenewedAt - START
      )
    )
  }
  await renewer.stop()

  expect(commits).toEqual([42, 2, 2, 2, 2, 2, 42])
  expect(renewedAfter).toEqual([
    [10_000, 10_000, 10_000, 10_000],
    [20_000, 20_000, 10_000, 10_000],
    [30_000, 30_000, 10_000, 10_000],
    [40_000, 40_000, 10_000, 10_000],
    [50_000, 50_000, 10_000, 10_000],
    [60_000, 60_000, 10_000, 10_000],
    [70_000, 70_000, 70_000, 70_000]
  ])
})
