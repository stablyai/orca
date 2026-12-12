import { AsyncLocalStorage } from 'node:async_hooks'
import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { StructuredAgentSessionTaskQueue } from '../host/structured-agent-session-task-queue'
import { createFreshInputAdmission } from './structured-agent-session-fresh-input-admission'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'

const body: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Synthetic input' }]
}

function accessRefusal() {
  return new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('projectAgentAccessDenied', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  })
}

function admission(validate: (insideLane: boolean) => Promise<void>, onQueued?: () => void) {
  const lane = new AsyncLocalStorage<boolean>()
  const tasks = new StructuredAgentSessionTaskQueue()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without optional admission hooks this path only reads serialize.
  const deps = {
    serialize: <T>(id: string, task: () => Promise<T>) => {
      const queued = tasks.serialize(id, () => lane.run(true, task))
      onQueued?.()
      return queued
    }
  } as StructuredAgentSessionDeliveryLoopDeps
  const admit = createFreshInputAdmission(
    deps,
    'session',
    {
      clientMessageId: 'message',
      fence: 1,
      payloadFingerprint: 'synthetic',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: null
    },
    () => ({ fence: 1, generation: 'synthetic', phase: 'ready' }),
    () => validate(lane.getStore() === true),
    async () => 'not-due'
  )
  return {
    run: (prepare: () => Promise<AgentJournalMessageItem>, signal?: AbortSignal) =>
      admit(() => ({ kind: 'sent', response: Promise.resolve() }), signal, prepare),
    serialize: <T>(task: () => Promise<T>) => deps.serialize('session', task),
    drain: () => tasks.serialize('session', async () => {})
  }
}

it('returns cancellation without revalidating a still-running serialized preparation', async () => {
  const preparing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const cancelled = new Error('synthetic cancellation')
  const controller = new AbortController()
  let allowed = true
  const input = admission(async () => {
    if (!allowed) {
      throw accessRefusal()
    }
  })
  const result = input.run(async () => {
    preparing.resolve()
    await release.promise
    return body
  }, controller.signal)
  try {
    await preparing.promise
    allowed = false
    controller.abort(cancelled)
    await expect(result).rejects.toBe(cancelled)
  } finally {
    release.resolve()
    await input.drain()
  }
})

it('preserves an authored refusal when the live check changes before its error is delivered', async () => {
  const checked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const refused = accessRefusal()
  let current: Error = refused
  const input = admission(async () => {
    const outcome = current
    checked.resolve()
    await release.promise
    throw outcome
  })
  const result = input.run(async () => body)
  await checked.promise
  current = new Error('synthetic replacement child')
  release.resolve()
  await expect(result).rejects.toBe(refused)
  await input.drain()
})

it('revalidates preparation failures on the host lane before returning the original failure', async () => {
  const failure = new Error('synthetic preparation failed')
  const input = admission(async (insideLane) => {
    if (!insideLane) {
      throw new Error('validation ran outside the host lane')
    }
  })
  await expect(
    input.run(async () => {
      throw failure
    })
  ).rejects.toBe(failure)
  await input.drain()
})

it('returns the preparation failure on abort while recovery waits for a busy lane', async () => {
  const failure = new Error('synthetic preparation failed')
  const controller = new AbortController()
  const recoveryQueued = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let awaitingRecovery = false
  let validations = 0
  const input = admission(
    async () => {
      validations++
    },
    () => {
      if (awaitingRecovery) {
        recoveryQueued.resolve()
      }
    }
  )
  const result = input.run(async () => {
    void input.serialize(() => release.promise)
    awaitingRecovery = true
    throw failure
  }, controller.signal)
  const rejected = expect(result).rejects.toBe(failure)
  try {
    await recoveryQueued.promise
    controller.abort(new Error('synthetic cancellation'))
    await rejected
  } finally {
    release.resolve()
    await input.drain()
  }
  expect(validations).toBe(1)
})

it('returns the recovery validation refusal when preparation failed without cancellation', async () => {
  const refusal = accessRefusal()
  let validations = 0
  const input = admission(async () => {
    if (++validations > 1) {
      throw refusal
    }
  })
  await expect(
    input.run(async () => {
      throw new Error('synthetic preparation failed')
    })
  ).rejects.toBe(refusal)
  await input.drain()
})
