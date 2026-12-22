import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerProcessIncarnation } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { observeStructuredSession } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { createWorkerReleaseFixture } from './worker-release.test-fixture'

afterEach(() => setStructuredAgentSessionHost(null))

/** An abandoned chat worker whose child died with the host: its lease reloads live but unreconciled. */
function abandonedChatWorkerAfterHostRestart() {
  const fixture = createWorkerReleaseFixture()
  const { db, runtime, activeRunId } = fixture
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const sessionId = createOrcaSessionId(randomUUID)
  const task = db.createTask({ spec: 'chat worker', runId: activeRunId })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: createOrcaSessionId(randomUUID) },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: mintStructuredWorkerHandle(),
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'repo::worktree',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  expect(db.abandonWorkerDispatch(dispatch.id, 'epoch-before-restart').disposition).toBe(
    'abandoned'
  )
  const resourceId = db.getWorkerTerminalResourceByOwner(dispatch.id)!.id
  let record: AgentSessionRecord = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId, unreconciled: true })
  )
  // What restart reconciliation writes once the recorded pid is absent on the host.
  const reconcileRestartLeases = vi.fn(async () => {
    record = {
      ...record,
      lease: {
        ...record.lease,
        claimStatus: 'released',
        ownerProcess: null,
        reservedSpawnToken: null,
        unreconciled: false,
        deathEvidence: {
          kind: 'pid-absent',
          detail: 'recorded pid absent on host',
          observedAt: 90_000,
          ownerFence: record.lease.runtimeFence,
          lastProvenAliveAt: record.lease.lastRenewedAt
        }
      }
    }
  })
  const conversation = () => agentSessionConversationView(record)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: release reads only these host and store members.
  setStructuredAgentSessionHost({
    // A history read opens the conversation; it holds no provider child.
    hasSession: () => true,
    isSessionTabVisible: () => false,
    publishBackgroundTasks: () => {},
    reconcileRestartLeases,
    reads: { agentStarting: () => false },
    deps: {
      store: {
        readOnly: false,
        getRecord: () => record,
        getConversation: (id: string) => (id === sessionId ? conversation() : null),
        listConversations: () => [conversation()],
        isSessionUnreadable: () => false,
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
      }
    }
  } as never)
  return { ...fixture, dispatchId: dispatch.id, resourceId, sessionId, reconcileRestartLeases }
}

describe('a chat worker whose session died with its host', () => {
  it('does not read an unreconciled pre-restart lease as live', () => {
    const { sessionId } = abandonedChatWorkerAfterHostRestart()
    expect(observeStructuredSession(sessionId).status).not.toBe('live')
  })

  it('releases once restart reconciliation proves the recorded child gone', async () => {
    const { db, call, dispatchId, resourceId, reconcileRestartLeases } =
      abandonedChatWorkerAfterHostRestart()

    const receipt = await call('orchestration.workerRelease', { dispatch: dispatchId })

    expect(reconcileRestartLeases).toHaveBeenCalled()
    expect(receipt).toMatchObject({ state: 'released', processAction: 'none' })
    expect(db.getWorkerTerminalResource(resourceId)?.release_state).toBe('released')
  })
})
