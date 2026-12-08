import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

it('returns a modelUnavailable failed start without stale model options and retries on the newly picked model', async () => {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    linksOnOpen: true,
    hostDeps: {
      agents: new StructuredAgentRegistry([
        {
          definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host uses the rig's adapter, only restingOptions/definition are read from the registry.
          adapter: {
            compact: () => {
              throw new Error('unused')
            },
            copyConversation: () => {
              throw new Error('unused')
            }
          } as unknown as StructuredAgentSessionAdapter
        }
      ])
    },
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: '/private-fixture/gemini' }
    }
  })
  rig = current
  const fence = () => current.store.getRecord(SESSION)!.lease.runtimeFence

  // Pin a model, open once so the chat has a durable handle link, then evict the idle child.
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: fence(),
    options: { model: 'gemini-4-neon', effort: 'high' },
    now: NOW
  })
  await eventually(() =>
    expect(current.store.getRecord(SESSION)?.providerHandleChain.length).toBeGreaterThan(0)
  )
  const priorHead = current.store.getRecord(SESSION)!.providerHandleChain.at(-1)
  await current.host.serialize(SESSION, () =>
    current.host.collaboratorsForTests().lifetime.stopAgent(SESSION, {
      cause: 'evict',
      resting: true
    })
  )

  // Next open fails with modelUnavailable (simulating sign-in change where gemini-4-neon is unlisted).
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionStartFailure(
      new Error('antigravity could not use gemini-4-neon'),
      'never',
      agentSessionFailureFact('modelUnavailable', {
        detail: providerDiagnostic('gemini-4-neon', 'log')
      })
    )
  )

  const { id, result } = current.send('Run check', undefined, { fence: fence() })
  expect(await result).toMatchObject({ ok: true })

  let returnedCard:
    | {
        messageId: string
        state: string
        returnedRejection?: { kind?: string }
        options?: Record<string, string>
      }
    | undefined
  await eventually(async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok).toBe(true)
    if (!page.ok) {
      return
    }
    returnedCard = page.page.queuedMessages?.find(
      (card) => card.messageId === id && card.state === 'returned'
    )
    expect(returnedCard).toBeDefined()
    const status = page.page.items.find(
      (item) => item.body.kind === 'status' && item.body.failure?.kind === 'modelUnavailable'
    )
    expect(status?.body).toMatchObject({
      kind: 'status',
      tone: 'error',
      text: "Antigravity couldn't use gemini-4-neon. Pick another model and send again."
    })
  })

  // Nothing ran on any fallback model, old handle link stays the head, and stale model/effort are stripped.
  expect(current.dispatch).not.toHaveBeenCalled()
  expect(current.store.getRecord(SESSION)!.providerHandleChain.at(-1)).toEqual(priorHead)
  expect(returnedCard?.returnedRejection?.kind).toBe('modelUnavailable')
  expect(returnedCard?.options?.model).toBeUndefined()
  expect(returnedCard?.options?.effort).toBeUndefined()

  // Pick a new model and Retry: dispatch uses the new model, never the stale refused model.
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: fence(),
    options: { model: 'gemini-3-flash', effort: 'low' },
    now: NOW + 1_000
  })
  const retried = await current.sendNow(id)
  expect(retried).toMatchObject({ ok: true })

  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
  expect(current.dispatch.mock.calls[0]![0].executionOptions).toMatchObject({
    model: 'gemini-3-flash',
    effort: 'low'
  })
})
