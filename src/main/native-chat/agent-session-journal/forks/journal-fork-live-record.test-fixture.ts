import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'

export const BASE_TIME = 1_800_000_000_000
export const WORKSPACE_ID = 'workspace-1'

export async function createLiveRecord(
  store: AgentSessionRecordStore,
  sessionId: string,
  suffix: string
) {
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
