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

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const WORKER_SESSION = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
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
    database.close()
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
})
