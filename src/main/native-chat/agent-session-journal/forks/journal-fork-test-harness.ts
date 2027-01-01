import { openTestAgentSessionDatabase } from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { SqlAgentSessionJournal } from '../store/journal-sql-store'

const BASE_TIME = 1_800_000_000_000
const WORKSPACE_ID = 'workspace-1'
async function createLiveRecord(store: AgentSessionRecordStore, sessionId: string, suffix: string) {
  const reserved = await store.reserveOwner({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: WORKSPACE_ID,
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: `spawn-${suffix}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${BASE_TIME}-${suffix.repeat(32)}`,
      fingerprint: `fp-${suffix}`
    },
    now: BASE_TIME
  })
  const fence = reserved.record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: {
      hostId: 'local',
      pid: 4001,
      processStartTimeMs: BASE_TIME,
      spawnToken: `spawn-${suffix}`
    },
    now: BASE_TIME
  })
  return store.proveOwner({
    sessionId,
    fence,
    link: {
      linkId: `link-${suffix}`,
      handle: claudeProviderHandle(`provider-${suffix}`, null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: BASE_TIME
    },
    launchAccount: { kind: 'untracked' },
    now: BASE_TIME
  })
}

const textMessage = (text: string) => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text }]
})

const journal = async (root: string, id: string) =>
  SqlAgentSessionJournal.open({
    database: await openTestAgentSessionDatabase(root),
    identity: {
      sessionId: id,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    }
  })

const operation = {
  callerKey: 'person',
  operationId: `${BASE_TIME}-${'6'.repeat(32)}`,
  fingerprint: 'move'
}
function moveReceipt(
  store: AgentSessionRecordStore,
  id: string,
  record: Awaited<ReturnType<typeof createLiveRecord>>
) {
  return store.founding.receipt({
    sessionId: id,
    location: record.location,
    accountHome: record.accountHome,
    provider: 'claude',
    operation,
    expectedFence: null,
    probe: { outcome: 'pid-absent' },
    claimKeyId: 'key',
    handoffOperationId: null,
    spawnToken: '',
    now: BASE_TIME
  })
}

export { BASE_TIME, WORKSPACE_ID, createLiveRecord, textMessage, journal, operation, moveReceipt }
