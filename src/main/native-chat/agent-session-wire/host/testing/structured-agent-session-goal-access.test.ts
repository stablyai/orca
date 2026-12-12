import { expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalThreadGoal
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionThreadGoalChange } from '../../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'

async function goalRig(starting = false) {
  let allowed = true
  let rig: QueuedMessageTestRig
  let goal: AgentJournalThreadGoal = {
    objective: 'Synthetic objective',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: NOW,
    updatedAt: NOW
  }
  rig = await createQueuedMessageTestRig({
    ...(starting ? { starting: true } : {}),
    hostDeps: {
      assertAgentAccess: async () => {
        if (!allowed) {
          throw new Error('synthetic project denial')
        }
      }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      changeThreadGoal: async ({ change, fence }) => {
        if (change.kind === 'set') {
          goal = { ...goal, objective: change.objective, status: 'active' }
        } else if (change.kind === 'status') {
          goal = { ...goal, status: change.status }
        }
        await rig.journal().appendItem(
          { provider: 'orca', clientMessageId: hostTestOperationId() },
          {
            kind: 'status',
            text: 'Synthetic provider goal state',
            threadGoal: change.kind === 'clear' ? { state: 'cleared' } : { state: 'set', goal }
          },
          { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        return { ok: true }
      }
    })
  })
  const change = (change: AgentSessionThreadGoalChange) => {
    const envelope = rig.envelope({ change }, 'agentSession.threadGoal', hostTestOperationId())
    return {
      id: envelope.clientOperationId,
      result: rig.host.changeThreadGoal(QUEUED_RIG_CALLER, { envelope, change })
    }
  }
  return { rig, change, deny: () => (allowed = false) }
}

const denied = {
  ok: false,
  refusal: {
    code: 'agent_session_operation_invalid',
    details: { reason: 'projectAgentAccessDenied' }
  }
}

it('refuses objective changes and unpause before journaling while keeping pause and clear available', async () => {
  const { rig, change, deny } = await goalRig()
  try {
    const first = await rig.workingSend()
    await rig.settleAccepted(first, 'opening')
    const identity = { provider: 'codex' as const, threadId: THREAD, turnId: 'active', ordinal: 0 }
    const running = {
      kind: 'turn' as const,
      turnId: 'active',
      userItemId: agentJournalSubmissionKey(first),
      startedAt: NOW,
      state: 'running' as const
    }
    const placement = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    await rig.journal().appendItem(identity, running, placement)
    deny()
    const objective = change({ kind: 'set', objective: 'Denied objective' })
    expect(await objective.result).toMatchObject(denied)
    expect(
      await rig
        .journal()
        .reads.itemBody(
          agentJournalItemKey({ provider: 'orca', clientMessageId: `thread-goal:${objective.id}` })
        )
    ).toBeNull()
    expect(await change({ kind: 'status', status: 'active' }).result).toMatchObject(denied)
    expect(await change({ kind: 'status', status: 'paused' }).result).toMatchObject({ ok: true })
    expect((await rig.journal().reads.threadGoalSource()).goal?.status).toBe('paused')
    expect(await change({ kind: 'clear' }).result).toMatchObject({ ok: true })
    expect((await rig.journal().reads.threadGoalSource()).goal).toBeNull()
    expect((await rig.host.currentWork(SESSION))?.working()).toBe(true)
    expect(rig.host.loadedSessionIds()).toEqual([SESSION])
    await rig
      .journal()
      .appendItem(
        identity,
        { ...running, state: 'completed', completedAt: NOW + 1, outcome: 'success' },
        placement
      )
    await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  } finally {
    await rig.dispose()
  }
})

it('rechecks a goal waiting for child readiness before admitting its objective', async () => {
  const { rig, change, deny } = await goalRig(true)
  try {
    const objective = change({ kind: 'set', objective: 'Denied after startup' })
    deny()
    rig.proveOpen()
    expect(await objective.result).toMatchObject(denied)
    expect(
      await rig
        .journal()
        .reads.itemBody(
          agentJournalItemKey({ provider: 'orca', clientMessageId: `thread-goal:${objective.id}` })
        )
    ).toBeNull()
    expect((await rig.journal().reads.threadGoalSource()).goal).toBeNull()
    await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  } finally {
    rig.proveOpen()
    await rig.dispose()
  }
})

it('withdraws an objective when access is revoked between its write and provider handoff', async () => {
  const { rig, change, deny } = await goalRig()
  try {
    await rig.settleAccepted(await rig.workingSend(), 'idle')
    const journal = rig.journal()
    const append = journal.appendClaimingAttachments.bind(journal)
    journal.appendClaimingAttachments = async (...args) => {
      const written = await append(...args)
      deny()
      return written
    }
    const objective = change({ kind: 'set', objective: 'Revoked at handoff' })
    expect(await objective.result).toMatchObject(denied)
    expect(
      await journal.reads.itemBody(
        agentJournalItemKey({ provider: 'orca', clientMessageId: `thread-goal:${objective.id}` })
      )
    ).toBeNull()
    expect((await journal.reads.threadGoalSource()).goal).toBeNull()
    await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  } finally {
    await rig.dispose()
  }
})

it('retires an idle denied child when its last ingress drains without a journal row', async () => {
  const { rig, change, deny } = await goalRig()
  const release = Promise.withResolvers<void>()
  try {
    await rig.settleAccepted(await rig.workingSend(), 'idle')
    const journal = rig.journal()
    const cursor = journal.cursor()
    const entered = Promise.withResolvers<void>()
    const readInOrder = journal.readInOrder.bind(journal)
    let hold = true
    journal.readInOrder = async (read) => {
      if (hold) {
        hold = false
        entered.resolve()
        await release.promise
      }
      return readInOrder(read)
    }
    expect(rig.providerEvents().publishChildWork?.([], () => {})).toEqual({ accepted: true })
    await entered.promise
    deny()
    expect(await change({ kind: 'status', status: 'active' }).result).toMatchObject(denied)
    expect(rig.host.loadedSessionIds()).toEqual([SESSION])
    release.resolve()
    expect(await rig.providerEvents().written?.()).toEqual({ ok: true })
    journal.readInOrder = readInOrder
    expect(journal.cursor()).toEqual(cursor)
    await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  } finally {
    release.resolve()
    await rig.dispose()
  }
})
