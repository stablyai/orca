import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { sendChatTask } from '../../methods/orchestration/chat-task-delivery'
import { syncCustomAcpAgents } from '../../../../acp/launch/custom-acp-launch-registry'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { readAnswerSenderRelayReport } from '../../../orchestration/mailbox/senders/answer-sender-relay-report'
import { workerStartOptionsAgent } from '../../../orchestration/workers/launch/worker-launch-observation'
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
  let observedEvents: ('send' | 'publish')[]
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

  function recordCustody(event: 'send' | 'publish') {
    observedEvents.push(event)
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
    observedEvents = []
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
        recordCustody('send')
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
        recordCustody('publish')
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
    syncCustomAcpAgents([])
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
    expect(observedEvents).toEqual(['send', 'publish'])
    expect(observedStages).toEqual(['dispatch_input', 'dispatch_input'])
    expect(visible.has(SESSION_Y)).toBe(true)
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
      await vi.waitFor(() => expect(visible.has(SESSION_Y)).toBe(stage === 'dispatch_input'))
    }
  )

  it('reopens a closed custom ACP worker whose agent id reaches the 64-character limit', async () => {
    vi.spyOn(h.runtime.parts.host, 'requireStore').mockReturnValue(partialRuntimeStore())
    const longAcpId = 'custom-acp-agent-identifier-at-the-sixty-four-character-boundary'
    const overLimitId = `${longAcpId}x`
    syncCustomAcpAgents([
      {
        id: longAcpId,
        name: 'Long Custom ACP',
        command: process.execPath,
        args: []
      }
    ])
    h.records.get(SESSION_Y)!.provider = longAcpId
    surfaces.reads.revealSession = async (sessionId) => ({
      sessionId,
      workspaceId: WORKSPACE_X,
      agent: longAcpId,
      readable: true
    })
    Object.assign(Reflect.get(hostRef.current!, 'reads'), surfaces.reads)
    h.db.db.prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?').run(
      JSON.stringify({
        agent: longAcpId,
        launch: {
          requested: { agent: longAcpId, model: null, effort: null },
          effective: { agent: longAcpId, model: null, effort: null }
        }
      }),
      owner.id
    )

    const receipt = resultOf(await send('Continue custom ACP work'))
    expect(receipt).toMatchObject({ runId, delivery: 'reopened', followUpOf: owner.id })
    const followUpWorker = h.db.workerDispatches.getWorkerDispatch(String(receipt.dispatchId))
    expect(workerStartOptionsAgent(followUpWorker!.start_options)).toBe(longAcpId)
    expect(JSON.parse(followUpWorker!.start_options).launch.requested.agent).toBe(longAcpId)
    expect(
      readAnswerSenderRelayReport({ version: 1, name: 'Long Custom ACP', agent: longAcpId })?.agent
    ).toBe(longAcpId)
    expect(
      readAnswerSenderRelayReport({ version: 1, name: 'Long Custom ACP', agent: overLimitId })
    ).toBeUndefined()
    expect(
      readAgentMessageSource({
        kind: 'agent',
        senders: [
          {
            party: { address: handle, terminalHandle: handle, orcaSessionId: SESSION_Y },
            agent: longAcpId,
            name: 'Long Custom ACP'
          }
        ]
      })?.senders[0]?.agent
    ).toBe(longAcpId)
    expect(
      readAgentMessageSource({
        kind: 'agent',
        senders: [
          {
            party: { address: handle, terminalHandle: handle, orcaSessionId: SESSION_Y },
            agent: overLimitId,
            name: 'Long Custom ACP'
          }
        ]
      })?.senders[0]?.agent
    ).toBeUndefined()
  })

  it('opens no tab when a closed retained worker refuses the task, and still refuses ordinary sends', async () => {
    Object.assign(hostRef.current!, {
      send: async () => ({
        ok: false,
        refusal: { code: 'session-unavailable', message: 'Sign in required' }
      })
    })
    const receipt = resultOf(await send('Failing retry'))
    expect(receipt).toMatchObject({ state: 'failed', delivery: 'reopened' })
    expect(visible.has(SESSION_Y)).toBe(false)
    expect(observedEvents).toEqual([])

    const closedDispatch = h.db.dispatches.getDispatchContextById(owner.id)!
    await expect(
      sendChatTask({
        db: h.db,
        dispatch: closedDispatch,
        from: { kind: 'agent', senders: [], orchestration: null },
        preamble: 'ordinary send'
      })
    ).rejects.toMatchObject({
      code: 'dispatch_preamble_undelivered',
      message: expect.stringContaining('The chat was closed.')
    })
  })

  it('keeps sleeping chats publishing eagerly and closed borrowed chats refused', async () => {
    visible.add(SESSION_Y)
    h.records.get(SESSION_Y)!.sleptAt = 1_000
    h.db.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET ownership_state = 'released', release_state = 'released'
          WHERE owner_dispatch_id = ?`
      )
      .run(owner.id)
    const sleeping = resultOf(await send('Wake sleeping chat'))
    expect(sleeping).toMatchObject({ delivery: 'reopened' })
    expect(observedEvents).toEqual(['publish', 'send'])

    visible.delete(SESSION_Y)
    delete h.records.get(SESSION_Y)!.sleptAt
    const borrowed = h.db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'Borrowed chat',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.parts.host.getRuntimeId()
    }).dispatch
    h.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: borrowed.id,
      handle: formatOrcaSessionAddress(SESSION_Y),
      paneKey: null,
      processIncarnation: null,
      hostScope,
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'external'
    })
    h.db.workerReports.settleWorkerReport({
      taskId: borrowed.task_id,
      dispatchId: borrowed.id,
      outcome: 'succeeded',
      result: 'done'
    })
    const refused = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        { from: ADDRESS_X, to: `dispatch:${borrowed.id}`, subject: 'Again', body: 'Again' },
        { sessionId: SESSION_X }
      )
    )
    expect(refused).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('has no worker Orca started that it can continue') }
    })
    expect(visible.has(SESSION_Y)).toBe(false)
  })
})
