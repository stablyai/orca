// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useStructuredAgentSessionSends } from './use-structured-agent-session-sends'
import type * as MessageSenderModule from './structured-agent-session-message-sender'
import type { StructuredAgentSessionQueueDelivery } from '../../../queue/structured-agent-session-queue-request'

const { sendMessage } = vi.hoisted(() => ({
  sendMessage: vi.fn<typeof MessageSenderModule.sendStructuredAgentSessionMessage>()
}))

vi.mock('./structured-agent-session-message-sender', async (importOriginal) => {
  const actual = await importOriginal<typeof MessageSenderModule>()
  return {
    ...actual,
    sendStructuredAgentSessionMessage: sendMessage
  }
})

afterEach(() => {
  cleanup()
  sendMessage.mockReset()
})

function makeQueue(
  overrides: Partial<StructuredAgentSessionQueueDelivery> = {}
): StructuredAgentSessionQueueDelivery {
  return {
    capability: 'supported',
    followUpsQueue: false,
    isWorking: true,
    stopping: false,
    session: {
      queuedMessages: []
    },
    prompts: [],
    ...overrides
  }
}

function renderSends(
  overrides: Partial<Parameters<typeof useStructuredAgentSessionSends>[0]> = {}
) {
  sendMessage.mockReturnValue({
    clientMessageId: 'msg-1',
    outcome: Promise.resolve('recorded' as const)
  })
  return renderHook(() =>
    useStructuredAgentSessionSends({
      sessionId: 'session-1',
      target: { kind: 'local' },
      activeAgent: 'codex',
      fence: 1,
      submissions: [],
      queuedMessageIds: [],
      queue: makeQueue(),
      historyLoaded: true,
      isWorking: true,
      ...overrides
    })
  )
}

it('queues a cross-agent switch mid-turn and keeps targetSelection in steer mode and on Ctrl+Enter', () => {
  const targetSelection = { agent: 'antigravity', options: { model: 'gemini-4-neon-medium' } }

  const steerMode = renderSends({ queue: makeQueue({ followUpsQueue: false }) })
  steerMode.result.current.send('second message', [], { targetSelection })
  expect(sendMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      delivery: 'queue-if-active',
      targetSelection
    })
  )

  const ctrlEnterWhileQueueOn = renderSends({ queue: makeQueue({ followUpsQueue: true }) })
  ctrlEnterWhileQueueOn.result.current.send('second message', [], {
    alternate: true,
    targetSelection
  })
  expect(sendMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      delivery: 'queue-if-active',
      targetSelection
    })
  )
})

it('leaves same-agent and no-selection steers unchanged mid-turn', () => {
  const hook = renderSends({ queue: makeQueue({ followUpsQueue: false }) })

  hook.result.current.send('follow up', [], { targetSelection: { agent: 'codex' } })
  const sameAgentCall = sendMessage.mock.calls[0]?.[0]
  expect(sameAgentCall?.delivery).toBeUndefined()
  expect(sameAgentCall?.targetSelection).toBeUndefined()

  hook.result.current.send('plain follow up')
  const noSelectionCall = sendMessage.mock.calls[1]?.[0]
  expect(noSelectionCall?.delivery).toBeUndefined()
  expect(noSelectionCall?.targetSelection).toBeUndefined()
})

it('still sends targetSelection on a cross-agent switch when the host lacks queue capability', () => {
  const targetSelection = { agent: 'antigravity' }
  const hook = renderSends({
    queue: makeQueue({ capability: 'unsupported', followUpsQueue: false })
  })
  hook.result.current.send('second message', [], { targetSelection })
  const call = sendMessage.mock.calls[0]?.[0]
  expect(call?.delivery).toBeUndefined()
  expect(call?.targetSelection).toEqual(targetSelection)
})
