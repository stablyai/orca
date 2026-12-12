import { expect, it, vi } from 'vitest'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createAgentAccessRetirement } from './structured-agent-session-access-retirement'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  SENT_SESSION_REQUEST_PRESENTATION,
  sentSessionRequestBody
} from '../../../../shared/native-chat/transcript/events/sent-session-request'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import * as retainedWork from './structured-agent-session-outgrown-retirement'

it('binds retirement to the checked session and child even when replacements share its fence', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement only reads the child, revision and journal cursors.
  const checked = {
    child: { fence: 7, generation: 'checked', phase: 'ready' },
    journal: {
      cursor: () => ({ epoch: 'fixture', sequence: 0 }),
      physicalCursor: () => ({ epoch: 'fixture', sequence: 0 })
    }
  } as StructuredAgentSessionHostSession
  const sessions = new Map([['session', checked]])
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'session' }))
  let decision = Promise.withResolvers<void>()
  const retirement = createAgentAccessRetirement(
    {
      deps: {
        assertAgentAccess: () => decision.promise,
        logger: { warn: () => {}, error: () => {} }
      },
      sessions,
      stopAgent: async (id, ending) => {
        const current = sessions.get(id)
        if (current && (!('onlyIf' in ending) || !ending.onlyIf || ending.onlyIf())) {
          current.child = null
        }
      }
    },
    () => ({
      currentWork: async () => ({
        kind: 'child-work',
        working: false,
        activeTurn: false,
        actionablePrompt: false,
        newestTurnCompletedAt: undefined
      }),
      childWork: () => [],
      childWorkOpen: () => false,
      providerHoldsDispatch: () => false
    })
  )
  const check = retirement.accessCheck.assertAgentAccess!
  const retireChecked = check(record)
  const replacement = { fence: 7, generation: 'replacement', phase: 'ready' as const }
  checked.child = replacement
  decision.reject(new Error('synthetic denial'))
  await expect(retireChecked).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  expect(checked.child).toBe(replacement)

  decision = Promise.withResolvers<void>()
  const retireReplacedSession = check(record)
  const reopened = { ...checked }
  sessions.set('session', reopened)
  decision.reject(new Error('synthetic denial'))
  await expect(retireReplacedSession).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  expect(reopened.child).toBe(replacement)

  decision = Promise.withResolvers<void>()
  const retireCurrent = check(record)
  decision.reject(new Error('synthetic denial'))
  await expect(retireCurrent).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  expect(reopened.child).toBeNull()
})

it('retires after consecutive display-only commits without holding the refusal on their reads', async () => {
  let allowed = true
  const rig = await createQueuedMessageTestRig({
    hostDeps: {
      assertAgentAccess: async () => {
        if (!allowed) {
          throw new Error('synthetic denial')
        }
      }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      changeThreadGoal: async () => ({ ok: true })
    })
  })
  const gates = [0, 1].map(() => ({
    reading: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>()
  }))
  let restore = () => {}
  try {
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    const { journal } = await rig.host.conversation(SESSION)
    await rig.host.flushStreamedEvents(SESSION)
    await rig.host.currentWork(SESSION)
    const waiting = [...gates]
    const reads = retainedWork.retainedStructuredAgentSessionWork
    const intercepted = vi
      .spyOn(retainedWork, 'retainedStructuredAgentSessionWork')
      .mockImplementation((...args) => {
        const work = reads(...args)
        return {
          ...work,
          currentWork: async () => {
            const gate = waiting.shift()
            if (gate) {
              gate.reading.resolve()
              await gate.release.promise
            }
            return work.currentWork()
          }
        }
      })
    restore = () => intercepted.mockRestore()
    const display = (index: number) =>
      journal.appendItem(
        { provider: 'orca', clientMessageId: `${SENT_SESSION_REQUEST_PRESENTATION}:${index}` },
        sentSessionRequestBody({ purpose: 'question', recipient: 'synthetic', subject: '' }),
        {
          fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
    allowed = false
    const change = { kind: 'set' as const, objective: 'Synthetic objective' }
    const refusal = rig.host.changeThreadGoal(QUEUED_RIG_CALLER, {
      change,
      envelope: rig.envelope({ change }, 'agentSession.threadGoal', hostTestOperationId())
    })
    await gates[0]!.reading.promise
    await display(0)
    gates[0]!.release.resolve()
    await expect(refusal).resolves.toMatchObject({
      ok: false,
      refusal: { details: { reason: 'projectAgentAccessDenied' } }
    })
    await gates[1]!.reading.promise
    await display(1)
    gates[1]!.release.resolve()
    await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  } finally {
    gates.forEach((gate) => gate.release.resolve())
    restore()
    await rig.dispose()
  }
})

it('rechecks a row-free operational revision change once', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement only reads these child, revision and journal fields.
  const session = {
    child: { fence: 7, generation: 'checked', phase: 'ready' },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'fixture', sequence: 0 }),
      physicalCursor: () => ({ epoch: 'fixture', sequence: 0 })
    }
  } as StructuredAgentSessionHostSession
  const retirement = createAgentAccessRetirement(
    {
      deps: {
        assertAgentAccess: () => Promise.reject(new Error('synthetic denial')),
        logger: { warn: () => {}, error: () => {} }
      },
      sessions: new Map([['session', session]]),
      stopAgent: async (_id, ending) => {
        if (!('onlyIf' in ending) || !ending.onlyIf || ending.onlyIf()) {
          session.child = null
        }
      }
    },
    () => ({
      currentWork: async () => {
        session.operationalRevision = 1
        return {
          kind: 'child-work',
          working: false,
          activeTurn: false,
          actionablePrompt: false,
          newestTurnCompletedAt: undefined
        }
      },
      childWork: () => [],
      childWorkOpen: () => false,
      providerHoldsDispatch: () => false
    })
  )
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'session' }))
  await expect(retirement.accessCheck.assertAgentAccess!(record)).rejects.toMatchObject({
    outcome: { state: 'rejected' }
  })
  expect(session.child).toBeNull()
})

it('returns denial after one stale work snapshot and retries retirement on the next commit', async () => {
  let allowed = true
  const rig = await createQueuedMessageTestRig({
    hostDeps: {
      assertAgentAccess: async () => {
        if (!allowed) {
          throw new Error('synthetic denial')
        }
      }
    },
    wrapAdapter: (scripted) => ({ ...scripted, changeThreadGoal: async () => ({ ok: true }) })
  })
  const retirementRead = new AsyncLocalStorage<boolean>()
  let moving = true
  let staleReads = 0
  let restore = () => {}
  try {
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    const { journal } = await rig.host.conversation(SESSION)
    await rig.host.flushStreamedEvents(SESSION)
    const display = (id: string) =>
      journal.appendItem(
        { provider: 'orca', clientMessageId: `${SENT_SESSION_REQUEST_PRESENTATION}:${id}` },
        sentSessionRequestBody({ purpose: 'question', recipient: 'synthetic', subject: '' }),
        {
          fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
    const retained = retainedWork.retainedStructuredAgentSessionWork
    const factory = vi
      .spyOn(retainedWork, 'retainedStructuredAgentSessionWork')
      .mockImplementation((...args) => {
        const reads = retained(...args)
        return {
          ...reads,
          currentWork: () => retirementRead.run(true, reads.currentWork)
        }
      })
    const read = journal.reads.work.bind(journal.reads)
    const worker = vi.spyOn(journal.reads, 'work').mockImplementation(async (...args) => {
      const answer = await read(...args)
      if (retirementRead.getStore() && moving) {
        await display(String(++staleReads))
      }
      return answer
    })
    restore = () => {
      worker.mockRestore()
      factory.mockRestore()
    }
    allowed = false
    const change = { kind: 'set' as const, objective: 'Synthetic objective' }
    await expect(
      rig.host.changeThreadGoal(QUEUED_RIG_CALLER, {
        change,
        envelope: rig.envelope({ change }, 'agentSession.threadGoal', hostTestOperationId())
      })
    ).resolves.toMatchObject({
      ok: false,
      refusal: { details: { reason: 'projectAgentAccessDenied' } }
    })
    expect(staleReads).toBeGreaterThan(0)
    expect(rig.host.loadedSessionIds()).toEqual([SESSION])
    moving = false
    await display('quiescent')
    await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  } finally {
    moving = false
    restore()
    await rig.dispose()
  }
})
