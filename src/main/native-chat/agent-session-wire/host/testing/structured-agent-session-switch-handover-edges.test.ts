import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { createConfiguredPermissionMode } from '../../../../bots/chats/bot-provider-switch-sync'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import { structuredWorkerOwesWork } from '../../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { buildOpenWorkerTaskSwitchHandoff } from '../../../../runtime/orchestration/workers/launch/worker-switch-handoff'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const WORKER_SESSION = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const ROOM_WORKER_SESSION = 'bot-group-member-worker'
const COORDINATOR_SESSION = '22222222-2222-4222-8222-222222222222'
const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

const openRigs: QueuedMessageTestRig[] = []
const openDbs: OrchestrationDb[] = []
const registeredHandles: string[] = []

afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  for (const handle of registeredHandles.splice(0)) {
    structuredWorkerIdentities.forget(handle)
  }
  for (const current of openRigs.splice(0)) {
    await current.dispose()
  }
  for (const database of openDbs.splice(0)) {
    if (!database.isClosed) {
      database.close()
    }
  }
})

function seedOpenWorkerTask(sessionId: string, spec: string) {
  const database = new OrchestrationDb(':memory:')
  openDbs.push(database)
  const handle = mintStructuredWorkerHandle()
  registeredHandles.push(handle)
  const run = database.runs.createRun({
    objective: 'Finish worker task',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.tasks.createTask({ spec, runId: run.id })
  const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.workerDispatches.markWorkerDispatchReady(dispatch.id)
  database.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(COORDINATOR_SESSION, dispatch.id)
  return { database, task, dispatch }
}

async function createWorkerRig(
  database: OrchestrationDb,
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  const current = await createQueuedMessageTestRig({
    sessionId: WORKER_SESSION,
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      hasOpenDispatch: (record) => structuredWorkerOwesWork(database, record),
      readOpenWorkerTaskHandoff: (record) =>
        buildOpenWorkerTaskSwitchHandoff({ db: database, record, devMode: false }),
      ...hostDeps
    }
  })
  openRigs.push(current)
  return current
}

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(WORKER_SESSION)
}

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

async function card(current: QueuedMessageTestRig, messageId: string) {
  const journal = current.host.collaboratorsForTests().sessions.get(WORKER_SESSION)?.journal
  return journal ? journal.queuedMessages.get(messageId) : null
}

describe('send-bound in-chat switching edge invariants', () => {
  it('allows an idle worker chat with an open task to switch agents, keeps the task open on the same chat, and hands off instructions and worker_done once', async () => {
    const spec = 'Tidy the README, then ask before finishing.'
    const { database, task, dispatch } = seedOpenWorkerTask(WORKER_SESSION, spec)
    const current = await createWorkerRig(database)

    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude inspected README.md.', 'turn-1')
    await current.settleAccepted(first, 'first')
    expect(structuredWorkerOwesWork(database, current.store.getRecord(WORKER_SESSION)!)).toBe(true)

    const before = current.dispatch.mock.calls.length
    const sent = await current.send('Continue on Codex', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: { dispatchState: 'pending' } } })
    expect(sent.ok && 'queued' in sent.value).toBe(false)

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    const switchedRecord = current.store.getRecord(WORKER_SESSION)!
    expect(switchedRecord.sessionId).toBe(WORKER_SESSION)
    expect(switchedRecord.provider).toBe('codex')
    expect(structuredWorkerOwesWork(database, switchedRecord)).toBe(true)
    expect(database.dispatches.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      task_id: task.id,
      assignee_orca_session_id: WORKER_SESSION
    })
    expect(database.tasks.getTask(task.id)?.status).toBe('dispatched')

    const handed = dispatchedText(current.dispatch.mock.calls[before]!)
    expect(handed).toContain('Claude inspected README.md.')
    expect(handed).toContain('[End of prior conversation context.]')
    expect(handed).toContain('Open worker task carried over to you in this chat.')
    expect(handed).toContain(
      `Your coordinator's Orca session ID is: orca_session_id:${COORDINATOR_SESSION}`
    )
    expect(handed).toContain(`Your task ID is: ${task.id}`)
    expect(handed).toContain(`Your Orca session ID is: orca_session_id:${WORKER_SESSION}`)
    expect(handed).toContain(spec)
    expect(handed).toContain('--type worker_done')
    expect(handed).toContain(
      `--task-id ${task.id} --dispatch-id ${dispatch.id} --outcome succeeded`
    )
    expect(handed).toContain('Continue on Codex')

    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'codex-1')
    expect(current.store.getRecord(WORKER_SESSION)?.providerHandoff).toBeUndefined()

    const followUp = await current.send('Second Codex turn', undefined, {
      fence: current.store.getConversation(WORKER_SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    expect(followUp).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    const secondText = dispatchedText(current.dispatch.mock.calls[before + 1]!)
    expect(secondText).toContain('Second Codex turn')
    expect(secondText).not.toContain('Open worker task carried over to you in this chat.')
    expect(secondText).not.toContain('Claude inspected README.md.')
  })

  it('hands off open worker task instructions when switching an idle worker chat with no prior conversation history', async () => {
    const spec = 'Verify tests after clearing context.'
    const { database, task, dispatch } = seedOpenWorkerTask(WORKER_SESSION, spec)
    const current = await createWorkerRig(database)

    const sent = await current.send('Take over after clear', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: { dispatchState: 'pending' } } })

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('codex')
    expect(database.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')

    const handed = dispatchedText(current.dispatch.mock.calls[0]!)
    expect(handed).not.toContain('[Conversation context carried over')
    expect(handed).toContain('Open worker task carried over to you in this chat.')
    expect(handed).toContain(`Your task ID is: ${task.id}`)
    expect(handed).toContain(spec)
    expect(handed).toContain('--type worker_done')
    expect(handed).toContain(
      `--task-id ${task.id} --dispatch-id ${dispatch.id} --outcome succeeded`
    )
    expect(handed).toContain('Take over after clear')
  })

  it('keeps switching blocked during a running worker turn and refuses sendNow/sendAll while background work runs or owes a wake-up', async () => {
    const spec = 'Keep running checks until done.'
    const { database, task, dispatch } = seedOpenWorkerTask(WORKER_SESSION, spec)
    let childWork: AgentChildWorkView[] = []
    const current = await createWorkerRig(database, {
      hostDeps: {
        statusSink: {
          publish: () => {},
          forget: () => {},
          readChildWork: () => childWork,
          readChildWorkHandles: () => new Set(childWork.map((child) => child.id))
        }
      }
    })

    // Running reply: cross-agent send queues, sendNow does not switch mid-turn.
    const running = await current.workingSend()
    const whileRunning = await current.send('Switch after reply ends', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!whileRunning.ok || !('queued' in whileRunning.value)) {
      throw new Error('expected pick to queue while worker reply runs')
    }
    const queuedId = whileRunning.value.queued.messageId
    const beforeSwitch = current.dispatch.mock.calls.length
    expect(await current.sendNow(queuedId)).toMatchObject({
      ok: true,
      value: { queued: { messageId: queuedId } }
    })
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls).toHaveLength(beforeSwitch)
    expect(await card(current, queuedId)).toMatchObject({ state: 'waiting' })

    // Active background work starting before the turn ends continues to block switching once idle.
    const bgHandle = { idKind: 'task_id', id: 'bg-live' } as const
    childWork = [
      childRecord({ id: 'bg-live', kind: 'command', providerId: 'bg-live', stoppable: true })
    ]
    current.host.publishChildWorkEvidence(WORKER_SESSION, [
      {
        type: 'live',
        observedAt: 1,
        child: {
          handle: bgHandle,
          kind: 'command',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])
    await current.settleAccepted(running, 'running')
    await current.host.queued.refresh.andDeliver(WORKER_SESSION)
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls).toHaveLength(beforeSwitch)

    const secondBg = await current.send('Second while bg runs', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(secondBg).toMatchObject({ ok: true, value: { queued: {} } })
    if (!secondBg.ok || !('queued' in secondBg.value)) {
      throw new Error('expected second pick to queue while background work runs')
    }
    const secondBgId = secondBg.value.queued.messageId
    expect(await current.sendNow(queuedId)).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'backgroundTasksRunning' }
      }
    })
    const page = await current.host.history({ sessionId: WORKER_SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages || page.page.queuedMessages.length !== 2) {
      throw new Error('expected two queued picks while background work runs')
    }
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const fence = current.store.getConversation(WORKER_SESSION)!.currentFence
    expect(
      await current.host.queued.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
        envelope: {
          ...current.envelope(
            { batch },
            'agentSession.queuedMessagesSendAll',
            hostTestOperationId()
          ),
          expectedRuntimeFence: fence
        },
        batch
      })
    ).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'backgroundTasksRunning' }
      }
    })
    expect(await card(current, queuedId)).toMatchObject({ state: 'waiting' })
    expect(await card(current, secondBgId)).toMatchObject({ state: 'waiting' })
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')

    // Settled child work still owing a wake-up on Claude continues to refuse sendNow.
    childWork = [
      childRecord({
        id: 'bg-live',
        kind: 'command',
        state: 'done',
        settledAt: HOST_TEST_NOW + 60_000
      })
    ]
    current.host.publishChildWorkEvidence(WORKER_SESSION, [
      { type: 'ended', observedAt: 2, handle: bgHandle, outcome: 'succeeded' }
    ])
    expect(await current.sendNow(queuedId)).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'backgroundTasksRunning' }
      }
    })
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')

    // Once owed wake-up clears, the drain automatically switches to Codex with the open task handoff.
    childWork = []
    current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(WORKER_SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeSwitch + 1))
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('codex')
    expect(dispatchedText(current.dispatch.mock.calls[beforeSwitch]!)).toContain(
      `--task-id ${task.id} --dispatch-id ${dispatch.id}`
    )
  })

  it('keeps permission checks unchanged when switching an idle worker chat with an open task', async () => {
    const { database } = seedOpenWorkerTask(WORKER_SESSION, 'Audit permissions.')
    const current = await createWorkerRig(database, {
      hostDeps: {
        configuredPermissionMode: createConfiguredPermissionMode({
          botOfRecord: () => null,
          getSettings: () => ({
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: 'full-access' }
          })
        })
      }
    })
    await current.store.replaceSessionOptions({
      sessionId: WORKER_SESSION,
      fence: current.store.getConversation(WORKER_SESSION)!.currentFence,
      permissionMode: 'ask',
      now: HOST_TEST_NOW
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    // Switching to an agent without approval modes is still refused.
    const refused = await current.send('Move to Pi', undefined, {
      targetSelection: { agent: 'pi' }
    }).result
    expect(refused).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'pickDropsApprovals' }
      }
    })
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')

    // Switching to Codex never widens the chat's Ask permission mode to Full access.
    const before = current.dispatch.mock.calls.length
    const allowed = await current.send('Move to Codex under Ask', undefined, {
      targetSelection: { agent: 'codex', permissionMode: 'full-access' }
    }).result
    expect(allowed).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(WORKER_SESSION)).toMatchObject({
      provider: 'codex',
      permissionMode: 'ask'
    })
  })

  it('keeps bot room agent mail blocked from switching while a task is open, then wakes held mail once the task closes', async () => {
    const { database, dispatch } = seedOpenWorkerTask(
      ROOM_WORKER_SESSION,
      'Keep room mail on current agent.'
    )
    let savedAgent: 'codex' | undefined
    const current = await createWorkerRig(database, {
      sessionId: ROOM_WORKER_SESSION,
      hostDeps: {
        resolveDefaultTargetSelection: (record) =>
          savedAgent && record.provider !== savedAgent ? { agent: savedAgent } : undefined
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    savedAgent = 'codex'

    const mailSource = {
      kind: 'agent' as const,
      senders: [],
      orchestration: {
        message: 'mail-notice' as const,
        mailbox: 'w',
        dispatchId: null,
        messages: []
      }
    }
    const beforeIdleMail = current.dispatch.mock.calls.length
    const idleMail = await current.send('Coordinator check-in', 'queue-if-active', {
      internal: true,
      from: mailSource
    }).result
    expect(idleMail).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeIdleMail + 1))
    expect(current.store.getRecord(ROOM_WORKER_SESSION)?.provider).toBe('claude')
    expect(dispatchedText(current.dispatch.mock.calls[beforeIdleMail]!)).toContain(
      'Coordinator check-in'
    )
    await current.settleAccepted(
      current.dispatch.mock.calls[beforeIdleMail]![0].clientMessageId,
      'idle-mail'
    )

    // Usage-limit-held room mail must not switch to the saved agent while the worker task stays open.
    await appendUsageLimitedTurn(current.journal(), {
      fence: current.store.getRecord(ROOM_WORKER_SESSION)!.lease.runtimeFence,
      resetsAt: HOST_TEST_NOW + 3_600_000
    })
    const beforeHeldMail = current.dispatch.mock.calls.length
    const heldMail = await current.send('Peer asks during limit', 'queue-if-active', {
      internal: true,
      from: mailSource
    }).result
    expect(heldMail).toMatchObject({ ok: true, value: { queued: {} } })
    await current.host.queued.refresh.andDeliver(ROOM_WORKER_SESSION)
    expect(current.store.getRecord(ROOM_WORKER_SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls).toHaveLength(beforeHeldMail)

    // Closing the open worker task wakes the held room mail and lets it move to the saved agent.
    database.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(dispatch.id)
    const roomRecord = current.store.getRecord(ROOM_WORKER_SESSION)!
    expect(structuredWorkerOwesWork(database, roomRecord)).toBe(false)
    current.host.queued.onWorkerTaskChanged(ROOM_WORKER_SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeHeldMail + 1))
    expect(current.store.getRecord(ROOM_WORKER_SESSION)?.provider).toBe('codex')
    expect(dispatchedText(current.dispatch.mock.calls[beforeHeldMail]!)).toContain(
      'Peer asks during limit'
    )
  })

  it('keeps an implicit saved-agent switch blocked behind an open task and wakes it once the task ends', async () => {
    const { database, dispatch } = seedOpenWorkerTask(
      WORKER_SESSION,
      'Finish before default switch.'
    )
    let savedAgent: 'codex' | undefined
    const current = await createWorkerRig(database, {
      hostDeps: {
        resolveDefaultTargetSelection: (record) =>
          savedAgent && record.provider !== savedAgent ? { agent: savedAgent } : undefined
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    savedAgent = 'codex'

    await current.store.updateRecord(WORKER_SESSION, {
      kind: 'staged-target-selection',
      targetSelection: { agent: 'codex', changedBy: { at: HOST_TEST_NOW, via: 'settings' } },
      now: HOST_TEST_NOW
    })
    const before = current.dispatch.mock.calls.length
    const sent = await current.send('Follow bot default').result
    expect(sent).toMatchObject({ ok: true, value: { queued: {} } })
    if (!sent.ok || !('queued' in sent.value)) {
      throw new Error('expected saved-agent follow to queue behind open worker task')
    }
    const queuedId = sent.value.queued.messageId
    await current.host.queued.refresh.andDeliver(WORKER_SESSION)
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(await current.sendNow(queuedId)).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'workerTaskOpen' }
      }
    })
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('claude')

    database.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(dispatch.id)
    current.host.queued.onWorkerTaskChanged(WORKER_SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(WORKER_SESSION)?.provider).toBe('codex')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Follow bot default')
  })

  it('keeps non-person host messages that inherit a composer-staged pick blocked behind an open task for both queued and direct submissions', async () => {
    const queuedSession = testOrcaSessionId('5a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c01')
    let queuedTaskOpen = false
    let resolveQueuedHome: ((home: typeof codexHome) => void) | undefined
    const seededQueued = seedOpenWorkerTask(queuedSession, 'Keep unattended pick blocked.')
    const queuedDb = seededQueued.database
    const rigQueued = await createWorkerRig(queuedDb, {
      sessionId: queuedSession,
      hostDeps: {
        hasOpenDispatch: () => queuedTaskOpen,
        readOpenWorkerTaskHandoff: (record) =>
          queuedTaskOpen
            ? buildOpenWorkerTaskSwitchHandoff({ db: queuedDb, record, devMode: false })
            : null,
        resolveSwitchAccountHome: () =>
          new Promise<typeof codexHome>((resolve) => {
            resolveQueuedHome = resolve
          })
      }
    })
    const running = await rigQueued.workingSend()
    await rigQueued.store.updateRecord(queuedSession, {
      kind: 'staged-target-selection',
      targetSelection: { agent: 'codex', changedBy: { at: HOST_TEST_NOW, via: 'composer' } },
      now: HOST_TEST_NOW
    })
    const queuedHost = await rigQueued.send('Unattended host wake', 'queue-if-active', {
      internal: true
    }).result
    if (!queuedHost.ok || !('queued' in queuedHost.value)) {
      throw new Error('expected non-person host message to queue while busy')
    }
    const hostCardId = queuedHost.value.queued.messageId
    expect(await rigQueued.journal().queuedMessages.get(hostCardId)).toMatchObject({
      unattended: true,
      targetSelection: { agent: 'codex' }
    })
    const beforeQueued = rigQueued.dispatch.mock.calls.length
    await rigQueued.settleAccepted(running, 'running-host')
    await eventually(() => expect(resolveQueuedHome).toBeDefined())
    queuedTaskOpen = true
    resolveQueuedHome!(codexHome)
    await rigQueued.host.queued.refresh.andDeliver(queuedSession)
    expect(rigQueued.store.getRecord(queuedSession)?.provider).toBe('claude')
    expect(rigQueued.dispatch.mock.calls).toHaveLength(beforeQueued)

    queuedTaskOpen = false
    rigQueued.host.queued.onWorkerTaskChanged(queuedSession)
    await eventually(() => expect(rigQueued.dispatch.mock.calls).toHaveLength(beforeQueued + 1))
    expect(rigQueued.store.getRecord(queuedSession)?.provider).toBe('codex')
    expect(dispatchedText(rigQueued.dispatch.mock.calls[beforeQueued]!)).toContain(
      'Unattended host wake'
    )

    const directSession = testOrcaSessionId('5a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c02')
    let directTaskOpen = false
    let resolveDirectHome: ((home: typeof codexHome) => void) | undefined
    const seededDirect = seedOpenWorkerTask(directSession, 'Keep direct host pick blocked.')
    const directDb = seededDirect.database
    const rigDirect = await createWorkerRig(directDb, {
      sessionId: directSession,
      hostDeps: {
        hasOpenDispatch: () => directTaskOpen,
        readOpenWorkerTaskHandoff: (record) =>
          directTaskOpen
            ? buildOpenWorkerTaskSwitchHandoff({ db: directDb, record, devMode: false })
            : null,
        resolveSwitchAccountHome: () =>
          new Promise<typeof codexHome>((resolve) => {
            resolveDirectHome = resolve
          })
      }
    })
    const init = await rigDirect.workingSend()
    await rigDirect.settleAccepted(init, 'init-direct')
    await rigDirect.store.updateRecord(directSession, {
      kind: 'staged-target-selection',
      targetSelection: { agent: 'codex', changedBy: { at: HOST_TEST_NOW, via: 'composer' } },
      now: HOST_TEST_NOW
    })
    const beforeDirect = rigDirect.dispatch.mock.calls.length
    const directHost = await rigDirect.send('Direct host wake', undefined, {
      internal: true
    }).result
    expect(directHost).toMatchObject({ ok: true, value: { submission: { origin: 'host' } } })
    await eventually(() => expect(resolveDirectHome).toBeDefined())
    directTaskOpen = true
    resolveDirectHome!(codexHome)
    await rigDirect.host.queued.refresh.andDeliver(directSession)
    expect(rigDirect.store.getRecord(directSession)?.provider).toBe('claude')
    expect(rigDirect.dispatch.mock.calls).toHaveLength(beforeDirect)

    directTaskOpen = false
    rigDirect.host.queued.onWorkerTaskChanged(directSession)
    await eventually(() => expect(rigDirect.dispatch.mock.calls).toHaveLength(beforeDirect + 1))
    expect(rigDirect.store.getRecord(directSession)?.provider).toBe('codex')
    expect(dispatchedText(rigDirect.dispatch.mock.calls[beforeDirect]!)).toContain(
      'Direct host wake'
    )
  })

  it('aborts an explicit switch when building open worker task handoff fails due to missing task, closed db, null db, or thrown error', async () => {
    const missingSession = testOrcaSessionId('4a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c01')
    const closedSession = testOrcaSessionId('4a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c02')
    const throwSession = testOrcaSessionId('4a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c03')
    const nullDbSession = testOrcaSessionId('4a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c04')

    // 1. Open dispatch exists, but its task row is missing.
    const seededMissing = seedOpenWorkerTask(missingSession, 'Must not lose task.')
    const rigMissing = await createWorkerRig(seededMissing.database, { sessionId: missingSession })
    const firstMissing = await rigMissing.workingSend()
    await rigMissing.settleAccepted(firstMissing, 'first-missing')
    seededMissing.database.db.exec('PRAGMA foreign_keys = OFF')
    seededMissing.database.db.prepare('DELETE FROM tasks WHERE id = ?').run(seededMissing.task.id)

    const beforeMissing = rigMissing.dispatch.mock.calls.length
    const missingSend = await rigMissing.send('Switch despite missing task', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(missingSend).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(async () =>
      expect(await rigMissing.journal().queuedMessages.returned()).toHaveLength(1)
    )
    expect(rigMissing.store.getRecord(missingSession)?.provider).toBe('claude')
    expect(rigMissing.dispatch.mock.calls).toHaveLength(beforeMissing)
    const returnedMissing = await rigMissing.journal().queuedMessages.returned()
    expect(returnedMissing[0]!.card.returnedRejection).toMatchObject({
      kind: 'agentSwitchFailed',
      neverReachedAgent: true
    })

    // 2. Orchestration DB is closed while the chat holds an open task.
    const seededClosed = seedOpenWorkerTask(closedSession, 'Must not switch on closed db.')
    const rigClosed = await createWorkerRig(seededClosed.database, {
      sessionId: closedSession,
      hostDeps: {
        hasOpenDispatch: () => true,
        readOpenWorkerTaskHandoff: (record) =>
          buildOpenWorkerTaskSwitchHandoff({ db: seededClosed.database, record, devMode: false })
      }
    })
    const firstClosed = await rigClosed.workingSend()
    await rigClosed.settleAccepted(firstClosed, 'first-closed')
    seededClosed.database.close()

    const beforeClosed = rigClosed.dispatch.mock.calls.length
    const closedSend = await rigClosed.send('Switch on closed db', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(closedSend).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(async () =>
      expect(await rigClosed.journal().queuedMessages.returned()).toHaveLength(1)
    )
    expect(rigClosed.store.getRecord(closedSession)?.provider).toBe('claude')
    expect(rigClosed.dispatch.mock.calls).toHaveLength(beforeClosed)

    // 3. Handoff builder throws an unexpected error.
    const seededThrow = seedOpenWorkerTask(throwSession, 'Must not switch on throw.')
    const rigThrow = await createWorkerRig(seededThrow.database, {
      sessionId: throwSession,
      hostDeps: {
        readOpenWorkerTaskHandoff: () => {
          throw new Error('handoff build exploded')
        }
      }
    })
    const firstThrow = await rigThrow.workingSend()
    await rigThrow.settleAccepted(firstThrow, 'first-throw')

    const beforeThrow = rigThrow.dispatch.mock.calls.length
    const throwSend = await rigThrow.send('Switch on throwing builder', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(throwSend).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(async () =>
      expect(await rigThrow.journal().queuedMessages.returned()).toHaveLength(1)
    )
    expect(rigThrow.store.getRecord(throwSession)?.provider).toBe('claude')
    expect(rigThrow.dispatch.mock.calls).toHaveLength(beforeThrow)

    // 4. Orchestration DB is null while the chat holds an open task (production default args).
    const seededNullDb = seedOpenWorkerTask(nullDbSession, 'Must not switch on null db.')
    const rigNullDb = await createWorkerRig(seededNullDb.database, {
      sessionId: nullDbSession,
      hostDeps: {
        hasOpenDispatch: () => true,
        readOpenWorkerTaskHandoff: (record) =>
          buildOpenWorkerTaskSwitchHandoff({ db: null, record, devMode: false })
      }
    })
    const firstNullDb = await rigNullDb.workingSend()
    await rigNullDb.settleAccepted(firstNullDb, 'first-null-db')

    const beforeNullDb = rigNullDb.dispatch.mock.calls.length
    const nullDbSend = await rigNullDb.send('Switch on null db', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(nullDbSend).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(async () =>
      expect(await rigNullDb.journal().queuedMessages.returned()).toHaveLength(1)
    )
    expect(rigNullDb.store.getRecord(nullDbSession)?.provider).toBe('claude')
    expect(rigNullDb.dispatch.mock.calls).toHaveLength(beforeNullDb)
    const returnedNullDb = await rigNullDb.journal().queuedMessages.returned()
    expect(returnedNullDb[0]!.card.returnedRejection).toMatchObject({
      kind: 'agentSwitchFailed',
      neverReachedAgent: true
    })
  })

  it('keeps open worker task handoff required and fail-closed across a non-restoring A -> B -> A round-trip switch', async () => {
    const roundTripSession = testOrcaSessionId('6a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c01')
    const spec = 'Carry task instructions across non-restoring A -> B -> A switch.'
    const { database, task, dispatch } = seedOpenWorkerTask(roundTripSession, spec)
    const altHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude-2' } as const
    let failDeliveryRead = false
    const current = await createWorkerRig(database, {
      sessionId: roundTripSession,
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : altHome),
        readOpenWorkerTaskHandoff: (record) => {
          if (failDeliveryRead) {
            throw new Error('handoff lost at delivery')
          }
          return buildOpenWorkerTaskSwitchHandoff({ db: database, record, devMode: false })
        }
      }
    })

    // 1. Switch Claude -> Codex before any turn completes (no previousHandleChain to restore).
    current.failNextStart(new AgentSessionAcquisitionRefusal('temporary', 'notSignedIn'))
    const toCodex = await current.send('Try Codex first', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    const toCodexId =
      toCodex.ok && 'submission' in toCodex.value ? toCodex.value.clientMessageId : ''
    await eventually(async () => {
      expect(current.store.getRecord(roundTripSession)?.provider).toBe('codex')
      expect((await current.submission(toCodexId, roundTripSession))?.dispatchState).toBe(
        'rejected'
      )
    })

    // 2. Non-restoring switch back Codex -> Claude leaves fromProvider === toProvider === 'claude'.
    current.failNextStart(new AgentSessionAcquisitionRefusal('temporary', 'notSignedIn'))
    const backToClaude = await current.send('Return to Claude', undefined, {
      fence: current.store.getConversation(roundTripSession)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    const backId =
      backToClaude.ok && 'submission' in backToClaude.value
        ? backToClaude.value.clientMessageId
        : ''
    await eventually(async () => {
      expect(current.store.getRecord(roundTripSession)?.provider).toBe('claude')
      expect((await current.submission(backId, roundTripSession))?.dispatchState).toBe('rejected')
    })
    const roundTripHandoff = current.store.getRecord(roundTripSession)?.providerHandoff
    expect(roundTripHandoff).toMatchObject({
      fromProvider: 'claude',
      toProvider: 'claude',
      contextRequired: true
    })
    expect(roundTripHandoff?.sameAgentRecovery).toBeUndefined()

    // 3. Delivery fails closed if building task handoff fails even though fromProvider === toProvider.
    failDeliveryRead = true
    const failedDelivery = await current.send('Deliver while handoff fails', undefined, {
      fence: current.store.getConversation(roundTripSession)!.currentFence
    }).result
    const failedDeliveryId =
      failedDelivery.ok && 'submission' in failedDelivery.value
        ? failedDelivery.value.clientMessageId
        : ''
    await eventually(async () =>
      expect((await current.submission(failedDeliveryId, roundTripSession))?.dispatchState).toBe(
        'rejected'
      )
    )
    expect(current.dispatch).not.toHaveBeenCalled()
    expect(current.store.getRecord(roundTripSession)?.providerHandoff?.contextRequired).toBe(true)

    // 4. Once task handoff succeeds, delivery injects full open worker task instructions.
    failDeliveryRead = false
    const recovered = await current.send('Deliver once handoff recovers', undefined, {
      fence: current.store.getConversation(roundTripSession)!.currentFence
    }).result
    expect(recovered).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
    const handed = dispatchedText(current.dispatch.mock.calls[0]!)
    expect(handed).toContain('Open worker task carried over to you in this chat.')
    expect(handed).toContain(`Your task ID is: ${task.id}`)
    expect(handed).toContain(spec)
    expect(handed).toContain(
      `--task-id ${task.id} --dispatch-id ${dispatch.id} --outcome succeeded`
    )
    expect(handed).toContain('Deliver once handoff recovers')
  })
})
