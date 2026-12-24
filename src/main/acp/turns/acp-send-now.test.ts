import { afterEach, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ACP_EXTENSION_SESSION_STEERING } from '../acp-dialects/acp-steering-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'
import { acpSendNowId, sendAcpMessageNow } from './acp-send-now'
import { AcpStructuredTurns } from './acp-structured-turns'

afterEach(disposeAgyHarnesses)

it('writes the waiting prompt again after its cancel and settles it once', async () => {
  const h = await createAgyHarness()
  h.send('m1', 'run it')
  await tick()
  h.toolCall()
  await tick()
  h.send('m2', 'read me')
  await tick()
  expect(acpSendNowId(h.turns)).toBe('m2')

  expect(sendAcpMessageNow(h.turns, 'm2')).toBe(true)
  expect(sendAcpMessageNow(h.turns, 'm2')).toBe(false)
  await tick()
  h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
  await tick()
  expect(h.cancels()).toBe(1)
  expect(h.prompts).toHaveLength(3)
  expect(h.turns.heldSends).toContain('m2')

  h.reply('PINEAPPLE')
  await tick()
  h.agent.reply(h.prompts[2]!, { stopReason: 'end_turn' })
  await tick()
  expect(h.settlements.map((each) => [each.clientMessageId, 'state' in each])).toEqual([
    ['m1', false],
    ['m2', false]
  ])
})

it('offers only the newest of several waiting prompts', async () => {
  const h = await createAgyHarness()
  h.send('m1', 'run it')
  await tick()
  h.toolCall()
  await tick()
  h.send('m2', 'first')
  await tick()
  h.send('m3', 'second')
  await tick()
  expect(acpSendNowId(h.turns)).toBe('m3')
})

it('cancels the turn for a steer held until the turn ends, then sends it once', async () => {
  const lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'agent-session',
    agent: 'omp',
    agentName: 'OMP',
    generation: 'generation',
    dialect: OMP_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: expect.unreachable
  })
  const first = Promise.withResolvers<{ stopReason: 'cancelled' }>()
  const prompt = vi.fn(() => first.promise)
  const cancel = vi.fn(async () => {})
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension: async () => ({}) },
    lane,
    steering: {
      sessionId: 'agent-session',
      protocol: { ...ACP_EXTENSION_SESSION_STEERING, steer: async () => 'turnEndRequired' }
    },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => 10,
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  turns.dispatch({ clientMessageId: 'm1', requestedAt: 1, prompt: [] }, 'cancel')
  turns.dispatch({ clientMessageId: 'm2', requestedAt: 2, prompt: [] }, 'steer')
  await tick()
  expect(cancel).not.toHaveBeenCalled()

  expect(sendAcpMessageNow(turns, 'm2')).toBe(true)
  expect(sendAcpMessageNow(turns, 'm2')).toBe(false)
  first.resolve({ stopReason: 'cancelled' })
  await tick()
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(prompt).toHaveBeenCalledTimes(2)
  lane.dispose()
})
