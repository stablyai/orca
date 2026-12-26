import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionResumeMarker } from '../../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

export const SESSION = 'session-working-1'
const THREAD = 'thread-1'
const HANDLE_ROOT = `codex:${JSON.stringify(THREAD)}`
export const NOW = 1_700_000_000_000
/** Opaque teardown IDs do not encode ancestry. */
const TEARDOWN_PREVIOUS = 'teardown-previous'

export function record(overrides: { chain?: AgentSessionRecord['providerHandleChain'] } = {}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a literal fixture standing in for a durable record; the code under test reads only lease, provider, location and providerHandleChain.
  return {
    schemaVersion: 2,
    sessionId: SESSION,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'codex',
    providerHandleChain: overrides.chain ?? [
      {
        linkId: 'link-1',
        handle: codexProviderHandle(THREAD),
        origin: 'created',
        mintedAtFence: 1,
        observedAt: NOW
      }
    ],
    accountHome: { variable: 'CODEX_HOME', path: '/home/codex' },
    lease: {
      sessionId: SESSION,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: NOW,
      lastRenewedAt: NOW,
      handoffOperationId: null,
      claimKeyId: 'key-1',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: NOW,
    updatedAt: NOW
  } as unknown as AgentSessionRecord
}

const CLAUDE_PROVIDER_SESSION = 'prov-session-1'

/** Claude close can advance the leaf UUID without changing conversation identity. */
export function claudeRecord(
  leafUuid: string | null,
  providerSessionId = CLAUDE_PROVIDER_SESSION
): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the base fixture is already record-shaped; this only swaps the provider and its Claude handle chain.
  return {
    ...record(),
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/claude' },
    providerHandleChain: [
      {
        linkId: 'link-1',
        handle: claudeProviderHandle(providerSessionId, leafUuid),
        origin: 'created',
        mintedAtFence: 1,
        observedAt: NOW
      }
    ]
  } as unknown as AgentSessionRecord
}

export function marker(
  overrides: Partial<AgentSessionResumeMarker> = {}
): AgentSessionResumeMarker {
  return {
    sessionId: SESSION,
    work: { kind: 'turn', id: 'turn-1' },
    recordedAt: NOW,
    trigger: 'quit',
    providerHandleRoot: HANDLE_ROOT,
    teardownId: TEARDOWN_PREVIOUS,
    latestUserItemId: null,
    ...overrides
  }
}

export function submission(
  clientMessageId: string,
  dispatchState: 'pending' | 'accepted' | 'rejected' | 'unknown',
  providerItemId: string | null = null
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: 'fp',
    dispatchState,
    providerItemId,
    reason: null,
    submittedAt: NOW,
    resolvedAt: null
  }
}

export function childRecord(
  child: Pick<AgentChildWorkView, 'id' | 'kind'> & Partial<AgentChildWorkView>
): AgentChildWorkView {
  return {
    state: 'working',
    membership: child.state === 'done' || child.state === 'idle' ? 'settled' : 'live',
    firstObservedAt: NOW,
    observedAt: NOW,
    stoppable: false,
    invocation: { invocationId: `spawn-${child.id}`, generation: 1 },
    ...child
  }
}
