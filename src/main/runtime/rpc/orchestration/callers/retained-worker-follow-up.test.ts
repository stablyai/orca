import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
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

import { UNVERIFIED_FOLLOW_UP_LINE } from '#shared/orchestration/mailbox/sender-verification'
import { ORCHESTRATION_WORKER_START_TASK_SPEC_MAX_BYTES } from '#shared/orchestration/workers/orchestration-worker-start-prompt-budget'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
const senderProof = vi.hoisted(() => ({ unverified: false }))
vi.mock('../../methods/orchestration/messaging/sender-proof', () => ({
  isCallerUnverified: () => senderProof.unverified
}))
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
    senderProof.unverified = false
    // The bot observer reads committed Dispatch rows in a microtask.
    await Promise.resolve()
    h.close()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('moves the only owned row before publishing or delivering the same saved conversation', async () => {
    h.records.get(SESSION_X)!.permissionMode = 'ask'
    h.records.get(SESSION_Y)!.permissionMode = 'full-access'
    const resource = h.db.workerTerminals.getWorkerTerminalResourceByOwner(owner.id)
    const receipt = resultOf(await send())
    expect(receipt).toMatchObject({ runId, delivery: 'reopened', followUpOf: owner.id })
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

  // The proof itself is mocked: a chat coordinator is always known, and only it can start work here.
  it.each([
    { caller: 'a sender Orca worked out', unverified: false, first: 'Continue here' },
    { caller: 'an unknown sender', unverified: true, first: UNVERIFIED_FOLLOW_UP_LINE }
  ])('heads the Task from a message by $caller accordingly', async ({ unverified, first }) => {
    senderProof.unverified = unverified
    visible.add(SESSION_Y)
    const receipt = resultOf(await send())
    expect(h.db.tasks.getTask(String(receipt.taskId))?.spec.split('\n')[0]).toBe(first)
  })

  it('starts a follow-up from an unknown sender whose message is at the Task size limit', async () => {
    senderProof.unverified = true
    visible.add(SESSION_Y)
    const body = 'a'.repeat(ORCHESTRATION_WORKER_START_TASK_SPEC_MAX_BYTES)
    const receipt = resultOf(await send(body))
    expect(h.db.tasks.getTask(String(receipt.taskId))?.spec).toBe(
      `${UNVERIFIED_FOLLOW_UP_LINE}\n\n${body}`
    )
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
