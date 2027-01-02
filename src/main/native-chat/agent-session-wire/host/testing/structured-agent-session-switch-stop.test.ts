import { afterEach, expect, it } from 'vitest'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { CODEX_STRUCTURED_AGENT } from '../../../../codex/structured/launch/codex-structured-agent-definition'
import { GAJAE_CODE_LAUNCH_SPEC } from '../../../../gajae-code/gajae-code-acp-launch-spec'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import type { StructuredAgentSessionDispatchInput } from '../../providers/structured-agent-session-dispatch-input'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const homes = {
  codex: { variable: 'CODEX_HOME', path: '/private-fixture/codex' },
  'gajae-code': { variable: 'GJC_CODING_AGENT_DIR', path: '/private-fixture/gajae-code' }
} as const
const original = 'the queued Stop draft'
const fresh = 'the different message after restart'
const cases = [
  ['codex', 'gajae-code', 'on Send now'],
  ['gajae-code', 'codex', 'on Send now'],
  ['codex', 'gajae-code', 'before Send now'],
  ['gajae-code', 'codex', 'before Send now'],
  ['codex', 'codex', 'without a switch'],
  ['gajae-code', 'gajae-code', 'without a switch'],
  ['codex', 'codex', 'while reopening'],
  ['gajae-code', 'gajae-code', 'while reopening']
] as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

function fencedEnvelope(
  current: QueuedMessageTestRig,
  method: string,
  fields: Record<string, unknown> = {}
) {
  return {
    ...current.envelope(fields, method, hostTestOperationId()),
    expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
  }
}

function stop(current: QueuedMessageTestRig) {
  return current.host.mutations.cancel(QUEUED_RIG_CALLER, {
    envelope: fencedEnvelope(current, 'agentSession.cancel')
  })
}

function sendNow(current: QueuedMessageTestRig, messageId: string) {
  return current.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
    envelope: fencedEnvelope(current, 'agentSession.queuedMessageSend', { messageId }),
    messageId
  })
}

const parked = (current: QueuedMessageTestRig) =>
  eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )

it.each(cases)('%s -> %s: Stop after handover (%s)', async (from, to, when) => {
  const providers = new Map<number, string>()
  const opening = Promise.withResolvers<void>()
  const releaseOpen = Promise.withResolvers<void>()
  let holdOpen = false
  const current = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    ...(from === 'gajae-code'
      ? {
          attach: {
            provider: from,
            agent: from,
            providerHandle: undefined,
            accountHome: homes[from]
          }
        }
      : {}),
    hostDeps: {
      agents: structuredAgentsDeclaringNothing([
        CODEX_STRUCTURED_AGENT,
        acpStructuredAgentDefinition(GAJAE_CODE_LAUNCH_SPEC)
      ]),
      resolveSwitchAccountHome: async (agent) => {
        expect(agent).toBe(to)
        return homes[to]
      }
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: (input) => {
        providers.set(input.fence, input.identity.agent)
        return adapter.acquire(input)
      },
      open: async (input) => {
        if (holdOpen) {
          holdOpen = false
          opening.resolve()
          await releaseOpen.promise
        }
        return adapter.open(input)
      }
    })
  })
  rig = current
  const journal = current.journal()
  const accept = async ({ clientMessageId }: StructuredAgentSessionDispatchInput) => ({
    state: 'accepted' as const,
    providerIdentity:
      to === 'codex'
        ? { provider: 'codex' as const, threadId: THREAD, turnId: clientMessageId, ordinal: 0 }
        : { provider: 'orca' as const, clientMessageId }
  })
  if (when === 'before Send now') {
    current.dispatch.mockImplementationOnce(accept)
    const switched = current.send('switch agents before queuing the draft', undefined, {
      targetSelection: { agent: to }
    })
    expect(await switched.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect(await current.submission(switched.id)).toMatchObject({ dispatchState: 'accepted' })
    )
    await parked(current)
    expect(current.store.getRecord(SESSION)?.provider).toBe(to)
  }
  const fence = current.store.getConversation(SESSION)!.currentFence
  await current.workingSend({ fence })
  const queued = await current.send(original, 'queue-if-active', {
    fence: current.store.getConversation(SESSION)!.currentFence,
    ...(when === 'on Send now' || when === 'while reopening'
      ? { targetSelection: { agent: to } }
      : {})
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('the opening send should make this draft queue', { cause: queued })
  }
  const { messageId } = queued.value.queued
  expect(await stop(current)).toMatchObject({ ok: true })
  await parked(current)
  expect(await current.drafts()).toMatchObject([{ messageId, state: 'waiting' }])

  const before = current.dispatch.mock.calls.length
  const writes: string[] = []
  if (when === 'while reopening') {
    holdOpen = true
    try {
      expect(await sendNow(current, messageId)).toMatchObject({ ok: true })
      await opening.promise
      expect(await journal.queuedMessages.get(messageId)).toMatchObject({ state: 'dispatched' })
      const send = await current.handoff(messageId)
      expect(send).toMatchObject({ dispatchState: 'pending', handoverRecorded: true })
      expect(send?.handedOverAt).toBeUndefined()
      expect(await stop(current)).toMatchObject({ ok: true, value: { cancelled: true } })
      expect(await current.handoff(messageId)).toMatchObject({ recovered: true })
    } finally {
      releaseOpen.resolve()
    }
  } else {
    const reached = Promise.withResolvers<number>()
    const leave = Promise.withResolvers<void>()
    current.dispatch.mockImplementationOnce(async ({ signal, fence, body }) => {
      reached.resolve(fence)
      await leave.promise
      signal?.throwIfAborted()
      writes.push(messageWords(body))
      return { state: 'admitted' }
    })
    expect(await sendNow(current, messageId)).toMatchObject({ ok: true })
    try {
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(before + 1))
      const handoverFence = await reached.promise
      expect(providers.get(handoverFence)).toBe(to)
      const record = current.store.getRecord(SESSION)
      expect(record?.provider).toBe(to)
      expect(record?.providerSwitchedAtFence).toEqual(from === to ? undefined : expect.any(Number))
      expect(current.journal()).toBe(journal)
      expect(await journal.queuedMessages.get(messageId)).toMatchObject({ state: 'dispatched' })
      const send = await current.handoff(messageId)
      expect(send).toMatchObject({ dispatchState: 'pending', handoverRecorded: true })
      // The agent is preparing it; the claim comes only right before a write.
      expect(send?.handedOverAt).toBeUndefined()
      expect(await stop(current)).toMatchObject({ ok: true, value: { cancelled: true } })
    } finally {
      leave.resolve()
    }
  }
  await eventually(async () =>
    expect(await current.handoff(messageId)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'cancelled', neverReachedAgent: true }
    })
  )
  await parked(current)
  expect(writes).toEqual([])
  expect(current.dispatch).toHaveBeenCalledTimes(before + (when === 'while reopening' ? 0 : 1))

  if (to === 'codex') {
    expect(await current.drafts()).toMatchObject([{ messageId, state: 'waiting' }])
    expect(await current.queuePause()).toEqual({ reason: 'stopped' })
    return
  }

  expect.soft(await current.drafts()).toMatchObject([{ messageId, state: 'returned' }])
  current.dispatch.mockImplementation((input) => {
    writes.push(messageWords(input.body))
    return accept(input)
  })
  await current.crashRestartHostFromDisk()
  await current.drafts()
  await parked(current)
  expect(writes).toEqual([])

  const sent = current.send(fresh, undefined, {
    fence: current.store.getConversation(SESSION)!.currentFence
  })
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await current.submission(sent.id)).toMatchObject({ dispatchState: 'accepted' })
  )
  await parked(current)
  expect.soft(writes).toEqual([fresh])
  expect(await current.drafts()).toMatchObject([{ messageId, state: 'returned' }])
  expect(await sendNow(current, messageId)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await current.handoff(messageId)).toMatchObject({ dispatchState: 'accepted' })
  )
  await parked(current)
  expect(writes).toEqual([fresh, original])
  expect(await current.drafts()).toEqual([])
})
