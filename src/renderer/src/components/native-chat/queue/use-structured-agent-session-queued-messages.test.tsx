// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { useStructuredAgentSessionQueuedMessages } from './use-structured-agent-session-queued-messages'

afterEach(cleanup)

let capability = 'supported'
vi.mock(
  '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useStructuredAgentSessionHostCapabilityState: () => capability
  })
)

const messages: AgentSessionQueuedMessage[] = Array.from({ length: 51 }, (_, position) => ({
  messageId: `queued-${position}`,
  position,
  state: 'waiting',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Queued note' }] },
  ...(position === 0 ? { batchRevision: 'host-snapshot' } : {})
}))

type Args = Parameters<typeof useStructuredAgentSessionQueuedMessages>[0]
const mutate: Args['mutate'] = async () => null
const dropped: Args['editTransport']['write'] = async () => ({ kind: 'dropped' })

it('sends one full ordered snapshot, preserves cards on a lost reply and retries with the same ID', async () => {
  const first = Promise.withResolvers<void>()
  const sent: { batch: unknown; operationId: string | undefined }[] = []
  const write: Args['editTransport']['write'] = async (
    method,
    fingerprintMethod,
    fields,
    operationId
  ) => {
    expect(method).toBe('agentSession.queuedMessagesSendAll')
    expect(fingerprintMethod).toBe(method)
    sent.push({ batch: fields.batch, operationId })
    await first.promise
    return {
      kind: 'not-done',
      notice: 'Could not confirm the send',
      failure: { kind: 'unconfirmed' }
    }
  }
  const args: Args = {
    enabled: true,
    batchCurrent: true,
    queuedMessages: messages,
    queuePause: { reason: 'stopped' },
    submissions: [],
    hasPendingPrompt: false,
    isWorking: false,
    steerInterrupts: false,
    stopping: false,
    transcriptShown: false,
    composerScopeKey: undefined,
    editTransport: {
      target: { kind: 'local' },
      sessionId: 'session',
      capable: false,
      write: dropped
    },
    admit: () => ({ target: { kind: 'local' }, write, mutate }),
    capturePresentation: () => () => false,
    mutate
  }
  const view = renderHook(useStructuredAgentSessionQueuedMessages, { initialProps: args })
  for (const count of [0, 1]) {
    view.rerender({ ...args, queuedMessages: messages.slice(0, count) })
    expect(view.result.current.sendAll).toBeUndefined()
  }
  capability = 'unsupported'
  view.rerender(args)
  expect(view.result.current.sendAll).toBeUndefined()
  capability = 'supported'
  view.rerender(args)
  const cards = view.result.current.cards
  view.rerender({
    ...args,
    queuedMessages: [{ ...messages[0]!, batchBlock: 'editing' }, ...messages.slice(1)]
  })
  expect(view.result.current.cards).toBe(cards)
  expect(view.result.current.sendAll?.block).toBe('editing')
  view.rerender({ ...args, hasPendingPrompt: true })
  expect(view.result.current.sendAll?.block).toBe('prompt')
  view.rerender({ ...args, isWorking: true })
  expect(view.result.current.sendAll?.block).toBe('working')
  view.rerender(args)
  const send = view.result.current.sendAll!.send
  await act(async () => {
    void send()
    expect(await send()).toBe(false)
  })
  expect(view.result.current.queuePending).toBe('sendAll')
  expect(sent).toEqual([
    {
      batch: { revision: 'host-snapshot', messageIds: messages.map(({ messageId }) => messageId) },
      operationId: expect.any(String)
    }
  ])
  await act(async () => first.resolve())
  expect(view.result.current.queuePending).toBeNull()
  expect(view.result.current.cards).toHaveLength(51)
  await act(async () => {
    expect(await view.result.current.sendAll!.send()).toBe(false)
  })
  expect(sent[1]).toEqual(sent[0])
})
