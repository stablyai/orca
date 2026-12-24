import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  sessionRecord,
  type SessionCallerHarness,
  WORKSPACE_X
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: { deps: { store: object } } | null } => ({
  current: null
}))
const chats = vi.hoisted(
  (): { create: (sessionId: string) => void; close: (sessionId: string) => void } => ({
    create: () => {},
    close: () => {}
  })
)
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)
// The provider boundary: starting and stopping the agent process behind a chat.
vi.mock('../../methods/structured-sessions/creation/structured-agent-session-create-lazy', () => ({
  createStructuredAgentSessionForWorktreeLazily: async (args: {
    envelope: { sessionId: string }
  }) => {
    chats.create(args.envelope.sessionId)
    return { ok: true, value: { fence: 7 } }
  }
}))
vi.mock('../../../agent-session/lifecycle/structured-agent-session-close', () => ({
  closeStructuredAgentSessionChild: async (
    sessionId: string,
    options: { afterClose?: () => void }
  ) => {
    chats.close(sessionId)
    options.afterClose?.()
    return { stopped: true, closeAttempted: true }
  }
}))

const git = {
  path: '/work/tree-x',
  head: 'abc',
  branch: 'main',
  isBare: false,
  isMainWorktree: false
}

const worktree = {
  ...git,
  git,
  id: WORKSPACE_X,
  repoId: 'repo_1',
  parentWorktreeId: null,
  childWorktreeIds: [],
  lineage: null,
  displayName: 'Worker workspace',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

describe('follow-up to a chat worker whose last follow-up went into its open chat', () => {
  let h: SessionCallerHarness
  let visible: Set<string>
  let workerSession: OrcaSessionId

  async function call(method: string, params: Record<string, unknown>, sessionId = SESSION_X) {
    return h.dispatch(orchestrationRequest(method, params, { sessionId }))
  }

  async function finish(receipt: Record<string, unknown>) {
    resultOf(
      await call(
        'orchestration.send',
        {
          from: formatOrcaSessionAddress(workerSession),
          type: 'worker_done',
          subject: 'Finished',
          payload: JSON.stringify({
            taskId: receipt.taskId,
            dispatchId: receipt.dispatchId,
            outcome: 'succeeded'
          })
        },
        workerSession
      )
    )
  }

  function followUp(dispatchId: unknown) {
    return call('orchestration.send', {
      from: ADDRESS_X,
      to: `dispatch:${String(dispatchId)}`,
      subject: 'Next work',
      body: 'Continue'
    })
  }

  /** A real chat worker-start, its report, and its release. */
  async function releasedChatWorker(): Promise<Record<string, unknown>> {
    const runId = idOf(
      resultOf(await call('orchestration.runCreate', { from: ADDRESS_X, objective: 'Continue' }))
        .run
    )
    const started = resultOf(
      await call('orchestration.workerStart', {
        from: ADDRESS_X,
        run: runId,
        spec: 'First work',
        agent: 'claude',
        worktree: `id:${WORKSPACE_X}`
      })
    )
    expect(started).toMatchObject({ state: 'ready' })
    await finish(started)
    resultOf(
      await call('orchestration.workerRelease', { from: ADDRESS_X, dispatch: started.dispatchId })
    )
    expect(h.db.getWorkerTerminalResourceByOwner(String(started.dispatchId))).toMatchObject({
      release_state: 'released'
    })
    return started
  }

  beforeEach(() => {
    visible = new Set([SESSION_X])
    h = createSessionCallerHarness(hostRef, () => ({ present: true, sessionIds: [...visible] }))
    chats.create = (sessionId) => {
      if (!isOrcaSessionId(sessionId)) {
        throw new Error(`expected an Orca session id, got ${sessionId}`)
      }
      workerSession = sessionId
      h.records.set(sessionId, sessionRecord(sessionId))
    }
    chats.close = (sessionId) => {
      visible.delete(sessionId)
      h.records.set(
        sessionId,
        sessionRecord(sessionId, {
          lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
        })
      )
    }
    const send: StructuredAgentSessionHost['send'] = async (_caller, request) => {
      const { sessionId, clientOperationId: clientMessageId } = request.envelope
      // A turn starts the chat's agent, as the real host does.
      h.records.set(sessionId, sessionRecord(sessionId))
      return {
        ok: true,
        replayed: false,
        fence: 7,
        cursor: { epoch: 'test', sequence: 1 },
        value: {
          clientMessageId,
          submission: {
            clientMessageId,
            fence: 7,
            payloadFingerprint: 'task',
            dispatchState: 'accepted',
            providerItemId: 'turn',
            reason: null,
            submittedAt: 1,
            resolvedAt: 2
          }
        }
      }
    }
    Object.assign(hostRef.current!.deps.store, {
      selectWritableRecord: (sessionId: string) => ({
        kind: h.records.has(sessionId) ? 'writable' : 'missing'
      })
    })
    Object.assign(hostRef.current!, {
      isSessionTabVisible: (sessionId: string) => visible.has(sessionId),
      revealSession: async (sessionId: string) => ({
        sessionId,
        workspaceId: WORKSPACE_X,
        agent: 'claude',
        readable: true
      }),
      send,
      hasSession: (sessionId: string) => h.records.get(sessionId)?.lease.claimStatus !== 'released'
    })
    vi.spyOn(h.runtime, 'requireStore').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat start reads only these settings.
      { getSettings: () => ({ agentDefaultSurface: 'chat', disabledTuiAgents: [] }) } as never
    )
    // Read only when a start has no agent, to list the ones the error offers.
    vi.spyOn(h.runtime, 'getClientSettings').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: that error reads only the disabled agents.
      { disabledTuiAgents: [] } as never
    )
    vi.spyOn(h.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(worktree)
    vi.spyOn(h.runtime, 'validateOrchestrationAgentLauncher').mockReturnValue()
    vi.spyOn(h.runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(h.runtime, 'publishStructuredAgentSessionTab').mockImplementation(async (input) => {
      visible.add(input.sessionId)
    })
  })

  afterEach(async () => {
    // The bot observer reads committed Dispatch rows in a microtask.
    await Promise.resolve()
    h.close()
    vi.restoreAllMocks()
  })

  it.each([
    ['the user opened the released chat', true],
    ['the user never opened the chat', false]
  ])('reopens after the chat closes when %s', async (_case, userOpens) => {
    const first = await releasedChatWorker()
    if (userOpens) {
      visible.add(workerSession)
    }
    const reopened = resultOf(await followUp(first.dispatchId))
    expect(reopened).toMatchObject({ delivery: 'reopened' })
    await finish(reopened)

    const inPlace = resultOf(await followUp(reopened.dispatchId))
    expect(inPlace).toMatchObject({ delivery: 'follow_up', state: 'ready' })
    await finish(inPlace)

    chats.close(workerSession)
    const again = resultOf(await followUp(inPlace.dispatchId))
    expect(again).toMatchObject({ delivery: 'reopened', followUpOf: inPlace.dispatchId })
    expect(h.db.getWorkerDispatch(String(again.dispatchId))?.start_options).toContain(
      '"agent":"claude"'
    )
  })
})
