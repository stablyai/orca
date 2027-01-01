import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import * as creation from '../../methods/structured-sessions/creation/structured-agent-session-create-lazy'
import {
  createStructuredWorkerSession,
  releaseStructuredWorkerSession
} from '../../methods/orchestration/structured-workers/orchestration-structured-worker-session'
import { reopenWorkerChat } from '../../methods/orchestration/worker/follow-up/worker-follow-up-placement'
import { dispatchReportMailbox } from '../../../orchestration/workers/reports/dispatch-report-mailbox'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness,
  WORKSPACE_X
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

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

const paneKey = mintStructuredWorkerPaneKey(SESSION_Y)
const processIncarnation = structuredWorkerProcessIncarnation(SESSION_Y)
const hostScope = JSON.stringify({ kind: 'local', hostId: 'local' })

describe('follow-up custody for retained worker chats', () => {
  let h: SessionCallerHarness
  let runId: string
  let handle: string
  let owner: { id: string; task_id: string }
  let visible: Set<string>
  let observedCustody: unknown[]
  let observedStages: unknown[]
  let deliveredTo: { sessionId: string; expectedRuntimeFence: number | null }[]
  let surfaces: Pick<StructuredAgentSessionHost, 'send'> & {
    tabs: Pick<StructuredAgentSessionHost['tabs'], 'isSessionTabVisible'>
    reads: Pick<StructuredAgentSessionHost['reads'], 'revealSession'>
  }

  function custodyRows(): unknown[] {
    return h.db.db
      .prepare(
        `SELECT id, owner_dispatch_id, prior_owner_dispatch_ids, ownership_state
           FROM worker_terminal_resources WHERE terminal_handle = ? ORDER BY id`
      )
      .all(handle)
  }

  function recordCustody() {
    observedCustody.push(custodyRows())
    observedStages.push(
      h.db.db
        .prepare(
          `SELECT w.stage FROM worker_dispatches w JOIN worker_terminal_resources r
             ON r.owner_dispatch_id = w.dispatch_id WHERE r.terminal_handle = ?`
        )
        .get(handle)?.stage
    )
  }

  function settledWorker(withCustody = true) {
    const { dispatch } = h.db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'Earlier work',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.parts.host.getRuntimeId()
    })
    if (withCustody) {
      h.db.workerAuthority.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle,
        paneKey,
        processIncarnation,
        hostScope,
        worktreeId: WORKSPACE_X,
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'created'
      })
    }
    h.db.workerDispatches.failWorkerStart(dispatch.id, 'dispatch_input', 'Prior attempt ended')
    return dispatch
  }

  function send(body = 'Continue here') {
    return h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: ADDRESS_X,
          to: `dispatch:${owner.id}`,
          subject: 'Next work',
          body
        },
        { sessionId: SESSION_X }
      )
    )
  }

  beforeEach(async () => {
    visible = new Set([SESSION_X])
    observedCustody = []
    observedStages = []
    deliveredTo = []
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [...visible]
    }))
    h.records.set(
      SESSION_Y,
      sessionRecord(SESSION_Y, {
        lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
      })
    )
    surfaces = {
      tabs: { isSessionTabVisible: (sessionId) => visible.has(sessionId) },
      reads: {
        revealSession: async (sessionId) => ({
          sessionId,
          workspaceId: WORKSPACE_X,
          agent: 'claude',
          readable: true
        })
      },
      send: async (_caller, request) => {
        const { sessionId, expectedRuntimeFence, clientOperationId } = request.envelope
        deliveredTo.push({ sessionId, expectedRuntimeFence })
        recordCustody()
        return {
          ok: true,
          replayed: false,
          fence: 7,
          cursor: { epoch: 'test', sequence: 1 },
          value: {
            clientMessageId: clientOperationId,
            queued: { messageId: clientOperationId, position: 1, state: 'waiting' }
          }
        }
      }
    }
    Object.assign(Reflect.get(hostRef.current!, 'reads'), surfaces.reads)
    Object.assign(hostRef.current!, {
      captureAgentStartDestination: () => null,
      tabs: surfaces.tabs,
      send: surfaces.send
    })
    vi.spyOn(h.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(worktree)
    vi.spyOn(h.runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockReturnValue()
    vi.spyOn(h.runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(h.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockImplementation(
      async (input) => {
        recordCustody()
        visible.add(input.sessionId)
      }
    )
    runId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_X, objective: 'Continue the saved worker' },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    handle = mintStructuredWorkerHandle()
    owner = settledWorker()
  })

  afterEach(async () => {
    // The bot observer reads committed Dispatch rows in a microtask.
    await Promise.resolve()
    h.close()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('observes the created chat copy even when it differs from the worker request', async () => {
    vi.spyOn(creation, 'createStructuredAgentSessionForWorktreeLazily').mockImplementation(
      async ({ envelope }) => {
        const { sessionId } = envelope
        h.records.set(sessionId, { ...sessionRecord(sessionId), agentCopy: 'claude.saved' })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker reads only the fence and the persisted record on success.
        return { ok: true, value: { fence: 7 } } as never
      }
    )
    const created = await createStructuredWorkerSession({
      runtime: h.runtime,
      worktreeId: WORKSPACE_X,
      dispatchId: 'new-worker',
      agent: 'claude',
      agentCopy: 'claude.requested',
      person: 'no-one'
    })
    try {
      expect(created.agentCopy).toBe('claude.saved')
    } finally {
      releaseStructuredWorkerSession(created.identity.sessionId, {
        forgetStructuredSessionMail: () => {}
      })
    }
  })

  it('reads the copy from the reopened chat record', async () => {
    h.records.get(SESSION_Y)!.agentCopy = 'claude.saved'
    const reopened = await reopenWorkerChat(h.runtime, h.db, handle)
    expect(reopened.chatSession?.agentCopy).toBe('claude.saved')
  })

  it.each([true, false])(
    'reopens a copy worker in its original chat with disabled=%s',
    async (disabled) => {
      const agentCopy = 'claude.gateway'
      const settings = {
        agentCopies: [{ id: agentCopy, agent: 'claude', name: 'Gateway', disabled }]
      }
      const store = { getSettings: () => settings }
      const client = { disabledTuiAgents: [] }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker only reads the settings here.
      vi.spyOn(h.runtime.parts.host, 'requireStore').mockReturnValue(store as never)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch validation checks the disabled agents.
      vi.spyOn(h.runtime.parts.host, 'getClientSettings').mockReturnValue(client as never)
      h.records.get(SESSION_Y)!.agentCopy = agentCopy
      h.db.db
        .prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?')
        .run(JSON.stringify({ agent: 'claude', agentCopy }), owner.id)
      const result = resultOf(await send())
      expect(result).toMatchObject({
        state: 'ready',
        launch: { effective: { agent: 'claude', sessionAgentCopy: 'claude.gateway' } }
      })
      expect(deliveredTo).toEqual([{ sessionId: SESSION_Y, expectedRuntimeFence: 7 }])
      expect(visible.has(SESSION_Y)).toBe(true)
    }
  )

  it('moves the only owned row before publishing or delivering the same saved conversation', async () => {
    h.records.get(SESSION_Y)!.agentCopy = 'claude.saved'
    h.records.get(SESSION_X)!.permissionMode = 'ask'
    h.records.get(SESSION_Y)!.permissionMode = 'full-access'
    const resource = h.db.workerTerminals.getWorkerTerminalResourceByOwner(owner.id)
    const receipt = resultOf(await send())
    expect(receipt).toMatchObject({ runId, delivery: 'reopened', followUpOf: owner.id })
    expect(receipt.launch).toMatchObject({ effective: { sessionAgentCopy: 'claude.saved' } })
    expect(receipt.taskId).not.toBe(owner.task_id)
    const newOwner = String(receipt.dispatchId)
    const expected = [
      {
        id: resource?.id,
        owner_dispatch_id: newOwner,
        prior_owner_dispatch_ids: JSON.stringify([owner.id]),
        ownership_state: 'owned'
      }
    ]
    expect(custodyRows()).toEqual(expected)
    expect(observedCustody).toEqual([expected, expected])
    expect(observedStages).toEqual(['retained_chat_before_brief', 'dispatch_input'])
    expect(h.db.workerTerminals.getWorkerTerminalResourceFormerlyOwnedBy(owner.id)?.id).toBe(
      resource?.id
    )
    expect(deliveredTo).toEqual([{ sessionId: SESSION_Y, expectedRuntimeFence: 7 }])
    expect(h.records.get(SESSION_Y)?.permissionMode).toBe('full-access')
    expect(h.db.dispatches.getDispatchContextById(newOwner)).toMatchObject({
      assignee_handle: handle,
      assignee_orca_session_id: SESSION_Y,
      creator_orca_session_id: SESSION_X
    })
  })

  it('records the settings an open chat runs on now, not the ones its worker started with', async () => {
    visible.add(SESSION_Y)
    h.records.get(SESSION_Y)!.options = { model: 'opus', effort: 'high' }
    const receipt = resultOf(await send())
    expect(receipt.delivery).toBe('follow_up')
    const worker = h.db.workerDispatches.getWorkerDispatch(String(receipt.dispatchId))
    expect(JSON.parse(worker!.start_options).launch).toEqual({
      requested: { agent: null, model: null, effort: null },
      effective: { agent: 'claude', model: 'opus', effort: 'high' },
      effectiveSource: 'session'
    })
  })

  it('stores a competing send on the follow-up that published the tab first', async () => {
    const entered = Promise.withResolvers<void>()
    const workspace = Promise.withResolvers<typeof worktree>()
    vi.mocked(h.runtime.parts.catalog.showManagedTerminalWorkspace)
      .mockResolvedValueOnce(worktree)
      .mockImplementationOnce(() => {
        entered.resolve()
        return workspace.promise
      })
    const competing = send('Steer the winner')
    await entered.promise
    const winner = resultOf(await send())
    const winningDispatchId = idOf({ id: winner.dispatchId })
    workspace.resolve(worktree)
    const steered = resultOf(await competing)
    expect(steered).toMatchObject({
      message: { to_handle: `dispatch:${winningDispatchId}`, body: 'Steer the winner' }
    })
    expect(custodyRows()).toHaveLength(1)
    expect(deliveredTo).toHaveLength(1)
  })

  it.each([
    ['retained_chat_before_brief', 'failed', 'failed', 'failed', 'before sending'],
    ['dispatch_input', 'start_unknown', 'pending', 'blocked', 'never saw']
  ] as const)(
    'recovers a restart at %s with one coordinator report',
    async (stage, workerState, dispatchState, taskState, wording) => {
      const resource = h.db.workerTerminals.getWorkerTerminalResourceByOwner(owner.id)!
      const { dispatch, task } = h.db.workerStarts.createStartingWorkerDispatch({
        taskSpec: 'Interrupted continuation',
        taskRunId: runId,
        creator: { kind: 'session', orcaSessionId: SESSION_X },
        maxDepth: 3,
        startOptions: {},
        runtimeEpoch: 'previous-runtime',
        followUpOf: owner.id,
        retainedChat: {
          authority: {
            resourceId: resource.id,
            ownerDispatchId: owner.id,
            handle,
            paneKey,
            processIncarnation,
            hostScope
          },
          effects: [],
          worktreeId: WORKSPACE_X
        }
      })
      expect(h.db.workerDispatches.getWorkerDispatch(dispatch.id)).toMatchObject({
        state: 'starting',
        stage: 'retained_chat_before_brief',
        agent_terminal_handle: handle
      })
      if (stage === 'dispatch_input') {
        h.db.workerStages.recordWorkerStage({ dispatchId: dispatch.id, stage })
      }
      await h.runtime.parts.workers.reportUnconfirmedWorkerStart(dispatch.id)
      await h.runtime.parts.workers.reportUnconfirmedWorkerStart(dispatch.id)
      expect(h.db.workerDispatches.getWorkerDispatch(dispatch.id)).toMatchObject({
        state: workerState,
        stage
      })
      expect(h.db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe(dispatchState)
      expect(h.db.tasks.getTask(task.id)?.status).toBe(taskState)
      expect(h.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)?.id).toBe(
        resource.id
      )
      const mailbox = dispatchReportMailbox(h.db, dispatch)
      expect(
        h.db.inbox
          .getAllMessagesForHandle(mailbox)
          .filter((mail) => mail.payload?.includes(dispatch.id))
      ).toEqual([expect.objectContaining({ body: expect.stringContaining(wording) })])
      expect(deliveredTo).toEqual([])
    }
  )
})
