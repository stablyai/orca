import { afterEach, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { room, setup } from '../../../../bots/groups/bot-group-recovery.test-fixture'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD } from '../../../../runtime/rpc/methods/structured-agent-session-cancel-method'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

async function sparingRig(
  readChildWork: () => AgentChildWorkView[],
  readChildWorkHandles: () => ReadonlySet<string>,
  duringStopGrace: () => Promise<void> = async () => {},
  sessionId = SESSION
): Promise<QueuedMessageTestRig> {
  return createQueuedMessageTestRig({
    sessionId,
    agent: 'claude',
    restartable: true,
    hostDeps: {
      statusSink: { publish: () => {}, forget: () => {}, readChildWork, readChildWorkHandles }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      awaitStoppedRequestEnd: duringStopGrace,
      backgroundTaskStops: () => ({
        supportsTaskStop: true,
        supportsStopAll: true,
        turnStopSparesTasks: true
      })
    })
  })
}

/** The Stop button's request, as a chat surface sends it. */
async function pressStop(current: QueuedMessageTestRig, sessionId = SESSION) {
  setStructuredAgentSessionHost(current.host)
  const { groups, store } = setup()
  store.put({ ...room(), members: [{ botId: 'scout', sessionId: MEMBER_SESSION }] })
  const envelope = current.envelope({}, 'agentSession.cancel', hostTestOperationId(), sessionId)
  const result = await STRUCTURED_AGENT_SESSION_CANCEL_METHOD.handler(
    { envelope },
    { runtime: groups.runtime }
  )
  // A session-ending Stop queues its wind-down behind the Stop on this lane.
  await current.host.serialize(sessionId, async () => {})
  return result
}

const MEMBER_SESSION = 'bot-group-member-scout'

const LISTED_TASK = childRecord({
  id: 'bg-agent',
  kind: 'agent',
  providerId: 'task-1',
  stoppable: true
})

function liveBackgroundAgent(id: string): AgentChildWorkEvidence {
  return {
    type: 'live',
    observedAt: 1,
    child: {
      handle: { idKind: 'task_id', id },
      kind: 'agent',
      residency: 'background',
      state: 'working',
      stoppable: true
    }
  }
}

it('keeps the agent and its background tasks when Stop interrupts a turn that spares them', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(childWork.length > 0 ? ['task-1'] : [])
  )
  rig = current
  await current.workingSend()
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  expect(child?.phase).toBe('ready')
  childWork = [LISTED_TASK]
  // Every open handle is recorded in the task strip, so Stop can spare the agent.
  current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

  expect(await pressStop(current)).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(current.cancelTurn).toHaveBeenCalledTimes(1)

  expect(current.closeSession).not.toHaveBeenCalled()
  expect(current.releaseAcquisition).not.toHaveBeenCalled()
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
})

it('ends the agent on Stop while a goal is active, since a spared task would wake it to go on', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(['task-1'])
  )
  rig = current
  await current.workingSend()
  current.providerEvents().appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'goal' },
    {
      kind: 'status',
      text: 'Goal set: Ship it',
      threadGoal: {
        state: 'set',
        goal: {
          objective: 'Ship it',
          status: 'active',
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 1,
          updatedAt: 1
        }
      }
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.host.flushStreamedEvents(SESSION)
  childWork = [LISTED_TASK]
  current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

  await pressStop(current)

  expect(current.closeSession).toHaveBeenCalledTimes(1)
})

async function writeReplyTurn(
  current: QueuedMessageTestRig,
  state: 'running' | 'interrupted',
  sendId?: string
): Promise<void> {
  current.providerEvents().appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'reply' },
    {
      kind: 'turn',
      turnId: 'reply',
      state,
      ...(sendId ? { userItemId: agentJournalSubmissionKey(sendId) } : {})
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.host.flushStreamedEvents(SESSION)
}

it.each([
  { reply: 'never ends', endsInGrace: false, agentCloses: 1 },
  { reply: 'ends within the first grace', endsInGrace: true, agentCloses: 0 }
])(
  'a second Stop ends the agent only while the interrupted reply still runs: it $reply',
  async ({ endsInGrace, agentCloses }) => {
    let childWork: AgentChildWorkView[] = []
    const current = await sparingRig(
      () => childWork,
      () => new Set(['task-1']),
      async () => {
        if (endsInGrace) {
          await writeReplyTurn(current, 'interrupted')
        }
      }
    )
    rig = current
    await current.settleAccepted(await current.workingSend(), 'reply')
    await writeReplyTurn(current, 'running')
    childWork = [LISTED_TASK]
    current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

    await pressStop(current)
    expect(current.closeSession).not.toHaveBeenCalled()

    await pressStop(current)
    expect(current.closeSession).toHaveBeenCalledTimes(agentCloses)
  }
)

it('fences a commands-only Stop and never escalates unlisted work to agent eviction', async () => {
  const id = 'codex-command:primary:one'
  const command = childRecord({ id, kind: 'command', providerId: id, stoppable: true })
  let views = [command]
  let unreadable = false
  const stopped: string[] = []
  const current = await createQueuedMessageTestRig({
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => views,
        readChildWorkHandles: () => {
          if (unreadable) {
            throw new Error('index unavailable')
          }
          return new Set(views.map((row) => row.id))
        }
      }
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      backgroundTaskStops: () => ({ supportsTaskStop: true, supportsStopAll: true }),
      stopBackgroundTasks: async ({ taskIds }) => {
        stopped.push(...taskIds)
        return { cancelled: true }
      }
    })
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'running')
  current.host.publishChildWorkEvidence(SESSION, [
    {
      type: 'live',
      observedAt: 1,
      child: {
        handle: { idKind: 'task_id', id },
        kind: 'command',
        residency: 'background',
        state: 'working',
        stoppable: true
      }
    }
  ])
  const fields = {
    turnId: 'background-tasks',
    scope: 'background-tasks',
    commandsOnly: true
  } as const
  const stop = (fence: number | null, op = hostTestOperationId()) =>
    current.host.mutations.cancel(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: {
        ...current.envelope(fields, 'agentSession.cancel', op),
        expectedRuntimeFence: fence
      }
    })
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  const fence = child!.fence
  expect((await stop(fence + 1)).ok).toBe(false)
  expect((await stop(null)).ok).toBe(false)
  unreadable = true
  expect((await stop(fence)).ok).toBe(false)
  unreadable = false
  views = [command, LISTED_TASK]
  expect((await stop(fence)).ok).toBe(false)
  views = []
  expect((await stop(fence)).ok).toBe(false)
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
  expect(stopped).toEqual([])
  views = [command]
  const save = current.store.commitOperationReceipt.bind(current.store)
  const receipt = vi.spyOn(current.store, 'commitOperationReceipt')
  receipt.mockRejectedValueOnce(new Error('cannot save'))
  expect((await stop(fence)).ok).toBe(false)
  receipt.mockImplementationOnce(async (row) => {
    await save(row)
    views = [command, LISTED_TASK]
  })
  const changed = hostTestOperationId()
  expect(await stop(fence, changed)).toMatchObject({
    ok: true,
    value: { cancelled: false, stillRunning: true }
  })
  views = [command]
  await stop(fence, changed)
  const history = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(
    history.ok &&
      history.page.items.filter(
        ({ body }) => body.kind === 'status' && body.failure?.backgroundStop === 'all'
      )
  ).toHaveLength(1)
  const sessions = current.host.collaboratorsForTests().sessions
  const session = sessions.get(SESSION)!
  receipt.mockImplementationOnce(async (row) => {
    await save(row)
    sessions.set(SESSION, { ...session, child: { ...child!, fence: fence + 1 } })
  })
  try {
    expect(await stop(fence)).toMatchObject({
      ok: true,
      value: { cancelled: false, stillRunning: true }
    })
  } finally {
    sessions.set(SESSION, session)
    receipt.mockRestore()
  }
  expect(stopped).toEqual([])
  const op = hostTestOperationId()
  expect(await stop(fence, op)).toMatchObject({ ok: true, value: { cancelled: true } })
  await stop(fence, op)
  expect(stopped).toEqual([id])
})

it('flags stillRunning on failed background-task stops without flagging already-finished tasks', async () => {
  let views: AgentChildWorkView[] = [LISTED_TASK]
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => views,
        readChildWorkHandles: () => new Set(views.map((row) => row.providerId ?? row.id))
      }
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      backgroundTaskStops: () => ({ supportsTaskStop: true, supportsStopAll: true }),
      stopBackgroundTasks: async () => ({ cancelled: false, stillRunning: true })
    })
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'running')
  current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

  const cancelTask = (taskId: string) => {
    const fields = {
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId
    } as const
    return current.host.mutations.cancel(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: current.envelope(fields, 'agentSession.cancel', hostTestOperationId())
    })
  }

  expect(await cancelTask('task-1')).toMatchObject({
    ok: true,
    value: { cancelled: false, stillRunning: true }
  })

  views = []
  const alreadyEnded = await cancelTask('task-1')
  expect(alreadyEnded).toMatchObject({ ok: true, value: { cancelled: false } })
  expect(alreadyEnded.ok && alreadyEnded.value.stillRunning).toBeUndefined()
})
