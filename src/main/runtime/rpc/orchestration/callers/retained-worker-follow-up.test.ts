import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '#shared/agent-session/view/chat-pane-address'
import { makeStructuredAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { AGENT_CONVERSATION_METHODS } from '../../methods/agent-conversations/agent-conversation-methods'
import { createStructuredAgentSessionForWorktreeLazily } from '../../methods/structured-sessions/creation/structured-agent-session-create-lazy'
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

vi.mock('../../methods/structured-sessions/creation/structured-agent-session-create-lazy', () => ({
  createStructuredAgentSessionForWorktreeLazily: vi.fn()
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
  let acceptBrief: boolean
  const published = new Set<string>()
  let surfaces: Pick<StructuredAgentSessionHost, 'send'> & {
    tabs: Pick<StructuredAgentSessionHost['tabs'], 'isSessionTabVisible' | 'getSessionTabId'>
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

  function publishStatus(sessionId: string, updatedAt = 2) {
    const subject = makeStructuredAgentStatusSubject(h.records.get(sessionId)!.location, sessionId)
    published.add(sessionId)
    agentHookServer.ingestStructuredStatus(
      {
        sessionId,
        workspaceId: WORKSPACE_X,
        status: 'working',
        hostExecutionOwned: true,
        agent: 'claude',
        latestPrompt: 'Worker brief',
        updatedAt
      },
      subject
    )
  }

  function setInventory(agents: Pick<RuntimeWorktreeAgentRow, 'paneKey' | 'orcaSessionId'>[]) {
    vi.spyOn(h.runtime.parts.overview, 'getWorktreePs').mockResolvedValue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list projects only the supplied row fields.
      worktrees: [{ worktreeId: WORKSPACE_X, displayName: 'Worker workspace', agents }] as never,
      truncated: false,
      totalCount: 1
    })
  }

  async function readAgentPanes(
    sessionId: string,
    places = [sessionId],
    transport?: RpcDispatchStreamingOptions
  ) {
    const dispatcher = new RpcDispatcher({
      runtime: h.runtime,
      methods: AGENT_CONVERSATION_METHODS
    })
    setInventory(
      places.map((id) => {
        const paneKey = chatPaneKey(id)
        const status = agentHookServer.getPublicStatusSnapshotForPane(paneKey)[0]!
        return { ...status, paneKey, orcaSessionId: sessionId, updatedAt: status.receivedAt }
      })
    )
    return {
      list: resultOf(await dispatcher.dispatch(orchestrationRequest('agent.list', {}), transport))
        .agents,
      show: resultOf(
        await dispatcher.dispatch(orchestrationRequest('agent.show', { id: sessionId }), transport)
      ).places
    }
  }

  function sendFromWorker(sessionId: string, requestId = 'worker-pane-envelope') {
    return h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: `orca_session_id:${sessionId}`,
          to: `run:${runId}`,
          type: 'merge_ready',
          subject: 'Reviewed output'
        },
        { sessionId, requestId }
      )
    )
  }

  async function expectWorkerPane(sessionId: string, dispatchId: string) {
    const dispatch = h.db.dispatches.getDispatchContextById(dispatchId)!
    const shown = resultOf(
      await h.dispatch(
        orchestrationRequest('orchestration.dispatchShow', { task: dispatch.task_id })
      )
    )
    expect(shown.dispatch).toMatchObject({
      id: dispatchId,
      assignee_pane_key: dispatch.assignee_pane_key
    })
    const reply = resultOf(await sendFromWorker(sessionId))
    const stored = h.db.inbox
      .getAllMessagesForHandle(`run:${runId}`)
      .find((message) => message.id === idOf(reply.message))!
    expect(stored.sender_pane_key).toBe(dispatch.assignee_pane_key)
    expect(stored.from_handle).toBe(dispatch.assignee_handle)
    const expected = [
      expect.objectContaining({ orcaSessionId: sessionId, paneKey: stored.sender_pane_key })
    ]
    expect(await readAgentPanes(sessionId)).toMatchObject({ list: expected, show: expected })
    return stored
  }

  beforeEach(async () => {
    acceptBrief = false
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
      tabs: {
        isSessionTabVisible: (sessionId) => visible.has(sessionId),
        getSessionTabId: (sessionId) =>
          visible.has(sessionId) ? structuredAgentSessionTabId(sessionId) : null
      },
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
        if (acceptBrief) {
          return {
            ok: true,
            replayed: false,
            fence: 7,
            cursor: { epoch: 'test', sequence: 1 },
            value: {
              clientMessageId: clientOperationId,
              submission: {
                clientMessageId: clientOperationId,
                fence: 7,
                payloadFingerprint: request.envelope.payloadFingerprint,
                dispatchState: 'accepted',
                providerItemId: 'accepted-brief',
                reason: null,
                submittedAt: 1,
                resolvedAt: 2
              }
            }
          }
        }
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
    Object.assign(Reflect.get(hostRef.current!, 'reads'), surfaces.reads, {
      agentStarting: () => false,
      startWindingDown: () => false
    })
    const deps = Reflect.get(hostRef.current!, 'deps')
    Object.assign(deps.store, {
      selectWritableRecord: (sessionId: string) =>
        h.records.has(sessionId)
          ? { kind: 'writable', record: h.records.get(sessionId)! }
          : { kind: 'missing' }
    })
    Object.assign(deps, {
      logger: { warn: console.warn, error: console.error, info: () => {} }
    })
    Object.assign(hostRef.current!, {
      captureAgentStartDestination: () => null,
      queued: { onWorkerTaskChanged: () => {} },
      close: async () => {},
      hasSession: () => false,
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
    for (const sessionId of published) {
      agentHookServer.dropStructuredStatus(
        makeStructuredAgentStatusSubject(h.records.get(sessionId)!.location, sessionId)
      )
    }
    published.clear()
    // The bot observer reads committed Dispatch rows in a microtask.
    await Promise.resolve()
    h.close()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('publishes the minted pane in inventory and outbound mail when a new structured worker accepts its brief', async () => {
    acceptBrief = true
    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, {
        location: { workspaceId: folderWorkspaceKey('home-fixture'), workspaceKind: 'folder' }
      })
    )
    vi.spyOn(h.runtime.parts.bots.records, 'list').mockReturnValue([
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch mode reads this bot's home id.
      { id: 'test-bot', name: 'Test bot', folderWorkspaceId: 'home-fixture' } as never
    ])
    vi.spyOn(h.runtime.parts.bots.botWork, 'started').mockResolvedValue()
    vi.spyOn(h.runtime.parts.catalog, 'detectProjectLaunchContext').mockRejectedValue(
      new Error('Fixture host')
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create reads settings from this store port.
    vi.spyOn(h.runtime.parts.host, 'requireStore').mockReturnValue({
      getSettings: () => ({ ...getDefaultSettings(tmpdir()), botWorkIntro: ['codeWork'] })
    } as never)
    const materialized = Promise.withResolvers<string>()
    const finishCreation = Promise.withResolvers<void>()
    vi.mocked(createStructuredAgentSessionForWorktreeLazily).mockImplementationOnce(
      async ({ envelope }) => {
        const { sessionId } = envelope
        h.records.set(sessionId, sessionRecord(sessionId))
        visible.add(sessionId)
        publishStatus(sessionId)
        materialized.resolve(sessionId)
        await finishCreation.promise
        return {
          ok: true,
          replayed: false,
          fence: 7,
          cursor: { epoch: 'test', sequence: 1 },
          value: {
            sessionId,
            fence: 7,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-start reads submission state, not page items.
            page: { items: [] } as never,
            unconfirmedClientMessageIds: []
          }
        }
      }
    )
    const start = h.dispatch(
      orchestrationRequest(
        'orchestration.workerStart',
        {
          run: runId,
          from: ADDRESS_X,
          spec: 'Review the output',
          worktree: `id:${WORKSPACE_X}`,
          agent: 'claude'
        },
        { sessionId: SESSION_X }
      )
    )
    const sessionId = await Promise.race([
      materialized.promise,
      start.then((reply) => {
        throw new Error(`worker-start returned before creating its chat: ${JSON.stringify(reply)}`)
      })
    ])
    try {
      const publicRow = [expect.objectContaining({ paneKey: chatPaneKey(sessionId) })]
      expect(await readAgentPanes(sessionId)).toMatchObject({ list: publicRow, show: publicRow })
    } finally {
      finishCreation.resolve()
    }
    const receipt = resultOf(await start)
    expect(receipt, JSON.stringify(receipt)).toMatchObject({
      state: 'ready',
      mode: { mode: 'structured', reason: 'chat_lineage' },
      effects: expect.arrayContaining([
        expect.objectContaining({ kind: 'terminal', action: 'created', sessionId }),
        expect.objectContaining({ kind: 'dispatch_input', state: 'accepted' })
      ])
    })
    const dispatchId = String(receipt.dispatchId)
    await expectWorkerPane(sessionId, dispatchId)
    const old = h.db.workerTerminals.getWorkerTerminalResourceByOwner(owner.id)!
    expect(
      h.db.terminalReleases.settleDeadWorkerTerminalRelease({
        requestingDispatchId: owner.id,
        resourceId: old.id,
        processIncarnation,
        expected: old,
        output: () => ({
          kind: 'structured_journal',
          content: '',
          archiveSource: 'fixture',
          archiveStatus: 'captured'
        })
      })
    ).toMatchObject({ disposition: 'released' })
    vi.mocked(h.runtime.parts.bots.records.list).mockReturnValue([])
    const stale = () =>
      h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: handle,
            to: `run:${runId}`,
            senderPaneKey: paneKey,
            type: 'worker_done',
            subject: 'Stale worker',
            body: 'This worker is gone',
            payload: JSON.stringify({ taskId: receipt.taskId, dispatchId, outcome: 'succeeded' })
          },
          { requestId: 'released-pane-replay', evidence: { terminalHandle: handle, paneKey } }
        )
      )
    const rejected = { action: 'rejected', code: 'worker_identity_changed' }
    const refused = resultOf(await stale())
    expect(refused.lifecycle).toMatchObject(rejected)
    expect(resultOf(await stale())).toMatchObject({
      lifecycle: rejected,
      message: { id: idOf(refused.message) },
      mutation: { replayed: true }
    })
    expect(h.db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
    expect(h.db.dispatches.getDispatchContextById(owner.id)?.capability_revoked_at).toEqual(
      expect.any(String)
    )
    const paired = await readAgentPanes(sessionId, [sessionId], {
      callerScope: { kind: 'runtime-paired', grants: [] },
      pairedDeviceId: 'test-peer'
    })
    const publicRow = [expect.objectContaining({ paneKey: chatPaneKey(sessionId) })]
    expect(paired).toMatchObject({ list: publicRow, show: publicRow })
  })

  it('publishes the retained pane on a ready follow-up and ignores late status from before the claim', async () => {
    acceptBrief = true
    publishStatus(SESSION_Y, 2)
    const receipt = resultOf(await send())
    const next = String(receipt.dispatchId)
    const worker = h.db.workerDispatches.getWorkerDispatch(next)!
    expect(worker.state).toBe('ready')
    expect(JSON.parse(worker.effects)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'terminal', action: 'reused', id: handle }),
        expect.objectContaining({ kind: 'dispatch_input', state: 'accepted' })
      ])
    )
    expect(h.db.dispatches.getDispatchContextById(owner.id)?.capability_revoked_at).toEqual(
      expect.any(String)
    )
    publishStatus(SESSION_Y, 1)
    const stored = await expectWorkerPane(SESSION_Y, next)
    const replay = resultOf(await sendFromWorker(SESSION_Y))
    expect(replay).toMatchObject({ message: { id: stored.id }, mutation: { replayed: true } })
    expect(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: `orca_session_id:${SESSION_Y}`,
            type: 'worker_done',
            subject: 'Stale report',
            body: 'Earlier task report',
            payload: JSON.stringify({
              taskId: owner.task_id,
              dispatchId: owner.id,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_Y }
        )
      )
    ).toMatchObject({ ok: false, error: { code: 'dispatch_inactive' } })
    expect(h.db.dispatches.getDispatchContextById(next)?.status).toBe('dispatched')

    const successor = '99999999-9999-4999-8999-999999999999'
    h.records.get(SESSION_Y)!.conversationCommand = {
      command: 'clear',
      state: 'completed',
      phase: 'committed',
      replacementSessionId: successor,
      operationId: 'clear',
      callerKey: 'worker'
    }
    h.records.set(successor, sessionRecord(successor))
    visible.delete(SESSION_Y)
    visible.add(successor)
    publishStatus(successor, 3)
    publishStatus(SESSION_Y, 2)
    const current = [expect.objectContaining({ orcaSessionId: SESSION_Y, paneKey })]
    expect(await readAgentPanes(SESSION_Y, [successor, SESSION_Y])).toMatchObject({
      list: current,
      show: current
    })
    expect(h.db.dispatches.getDispatchContextById(next)?.assignee_pane_key).toBe(paneKey)
  })

  it('publishes the existing worker pane when worker-start names its terminal explicitly', async () => {
    acceptBrief = true
    visible.add(SESSION_Y)
    publishStatus(SESSION_Y)
    const receipt = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.workerStart',
          {
            run: runId,
            from: ADDRESS_X,
            spec: 'Review the output again',
            terminal: handle
          },
          { sessionId: SESSION_X }
        )
      )
    )
    expect(receipt, JSON.stringify(receipt)).toMatchObject({
      state: 'ready',
      effects: expect.arrayContaining([
        expect.objectContaining({ kind: 'terminal', action: 'reused', id: handle }),
        expect.objectContaining({ kind: 'dispatch_input', state: 'accepted' })
      ])
    })
    await expectWorkerPane(SESSION_Y, String(receipt.dispatchId))
  })

  it('keeps the PTY pane key in list and show', async () => {
    const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const terminalPane = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    setInventory([{ orcaSessionId: sessionId, paneKey: terminalPane }])
    vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
    vi.spyOn(agentHookServer, 'terminalAgentPlaces').mockResolvedValue([{ paneKey: terminalPane }])
    vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockReturnValue([
      {
        orcaSessionId: sessionId,
        paneKey: terminalPane,
        worktreeId: WORKSPACE_X,
        connectionId: null,
        state: 'working',
        prompt: '',
        receivedAt: 1,
        stateStartedAt: 1
      }
    ])
    const dispatcher = new RpcDispatcher({
      runtime: h.runtime,
      methods: AGENT_CONVERSATION_METHODS
    })
    const expected = [
      expect.objectContaining({ orcaSessionId: sessionId, kind: 'terminal', paneKey: terminalPane })
    ]
    const list = resultOf(await dispatcher.dispatch(orchestrationRequest('agent.list', {})))
    const show = resultOf(
      await dispatcher.dispatch(orchestrationRequest('agent.show', { id: sessionId }))
    )
    expect(list.agents).toEqual(expected)
    expect(show.places).toEqual(expected)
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
