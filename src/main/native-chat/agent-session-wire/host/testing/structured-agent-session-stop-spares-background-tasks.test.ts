import { afterEach, expect, it } from 'vitest'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { CancelParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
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
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { room, setup } from '../../../../bots/bot-group-recovery.test-fixture'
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

it('ends the agent on Stop when it also runs work the task strip does not list', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(childWork.length > 0 ? ['task-1'] : [])
  )
  rig = current
  await current.workingSend()
  childWork = [LISTED_TASK]
  // The provider reports a background agent that never made it into the listed tasks.
  current.host.publishChildWorkEvidence(SESSION, [
    liveBackgroundAgent('task-1'),
    liveBackgroundAgent('task-unlisted')
  ])

  expect(await pressStop(current)).toMatchObject({ ok: true, value: { cancelled: true } })

  expect(current.closeSession).toHaveBeenCalled()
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

it.each([
  { from: 'a caller without a task strip', sessionId: SESSION, viaChat: false },
  { from: "a group room, on its member's session", sessionId: MEMBER_SESSION, viaChat: true }
])('ends the agent and its listed tasks on a Stop from $from', async ({ sessionId, viaChat }) => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(['task-1']),
    undefined,
    sessionId
  )
  rig = current
  await current.workingSend({ sessionId })
  childWork = [LISTED_TASK]
  current.host.publishChildWorkEvidence(sessionId, [liveBackgroundAgent('task-1')])

  await (viaChat ? pressStop(current, sessionId) : current.stop())
  await current.host.serialize(sessionId, async () => {})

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

it.each([
  { opener: 'the send the first Stop was for', opensFromSend: true, agentCloses: 1 },
  { opener: 'a finished background task', opensFromSend: false, agentCloses: 0 }
])(
  'after a Stop pressed before any turn opened, a Stop of a turn opened by $opener closes the agent $agentCloses times',
  async ({ opensFromSend, agentCloses }) => {
    let childWork: AgentChildWorkView[] = []
    const current = await sparingRig(
      () => childWork,
      () => new Set(['task-1'])
    )
    rig = current
    const sendId = await current.workingSend()
    childWork = [LISTED_TASK]
    current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

    await pressStop(current)
    await current.settleAccepted(sendId, 'reply')
    await writeReplyTurn(current, 'running', opensFromSend ? sendId : undefined)
    expect(current.closeSession).not.toHaveBeenCalled()

    await pressStop(current)
    expect(current.closeSession).toHaveBeenCalledTimes(agentCloses)
  }
)

it('requires fresh consent when a provider reuses a reviewed command handle before Stop arrives', async () => {
  const server = new AgentHookServer()
  let children: AgentChildWorkView[] = []
  let beforeDispatch: (() => void) | undefined
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: {
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, evidence, provider) => {
          const result = server.structuredChildWork.ingest(subject, evidence, provider)
          children = server.structuredChildWork.views(subject)
          return result
        },
        readChildWork: () => children
      }
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      stopBackgroundTasks: async ({ taskIds, targetCurrent }) => {
        beforeDispatch?.()
        return { cancelled: taskIds.some((id) => targetCurrent?.(id) !== false) }
      }
    })
  })
  rig = current
  await current.workingSend()
  const stop = (review: AgentChildWorkView) => {
    const fields = {
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: 'shell-1',
      reviewedCommand: { runtimeFence: 1, childWorkId: review.id, invocation: review.invocation }
    }
    const envelope = current.envelope(fields, 'agentSession.cancel', hostTestOperationId())
    return current.host.cancel(QUEUED_RIG_CALLER, CancelParams.parse({ envelope, ...fields }))
  }
  const handle = { idKind: 'task_id', id: 'shell-1' } as const
  const start = (
    observedAt: number,
    kind: 'unknown' | 'command' = 'command'
  ): AgentChildWorkEvidence => ({
    type: 'live',
    observedAt,
    child: {
      handle,
      kind,
      name: 'build',
      residency: 'background',
      state: 'working',
      stoppable: true
    }
  })
  current.host.publishChildWorkEvidence(SESSION, [start(0, 'unknown')])
  const [unclassified] = children
  current.host.publishChildWorkEvidence(SESSION, [start(1)])
  const [original] = children
  expect(original).toMatchObject({
    id: unclassified.id,
    invocation: unclassified.invocation,
    kind: 'command',
    providerId: handle.id
  })
  expect(await stop(original)).toMatchObject({ ok: true, value: { cancelled: true } })
  let land = () => {}
  beforeDispatch = () =>
    current.host.publishChildWorkEvidence(
      SESSION,
      [{ type: 'removed', handle, observedAt: 2 }, start(3)],
      {
        appendItem: () => {},
        publishChildWork: (_, publish) => {
          land = () => publish(current.journal(), 1)
          return { accepted: true }
        }
      }
    )
  // The adapter already has the ID when ownership changes.
  expect(await stop(original)).toMatchObject({ ok: true, value: { cancelled: false } })
  beforeDispatch = undefined
  // Live ownership moved, but even the host's stored view still shows the reviewed run.
  expect(children[0]).toBe(original)
  expect(await stop(original)).toMatchObject({ ok: true, value: { cancelled: false } })
  land()
  const [replacement] = children
  expect(replacement.id).not.toBe(original.id)
  expect(await stop(original)).toMatchObject({ ok: true, value: { cancelled: false } })
  expect(await stop(replacement)).toMatchObject({ ok: true, value: { cancelled: true } })
})
