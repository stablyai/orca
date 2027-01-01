// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { headSendableQueuedMessageCard } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import {
  dropStructuredAgentSessionSends,
  resetStructuredAgentSessionSendsForTests
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import {
  getStructuredAgentSessionPendingSends,
  updateStructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  beginSend,
  finish,
  handBack,
  retainUnconfirmed
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-runtime'
import { takeStructuredAgentSessionSendSlot } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-slot'
import { NativeChatQueueHeader } from './NativeChatQueueHeader'
import { useStructuredAgentSessionQueuedMessages } from './use-structured-agent-session-queued-messages'

afterEach(() => {
  resetStructuredAgentSessionSendsForTests()
  vi.restoreAllMocks()
  cleanup()
})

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
    fields: Record<string, unknown>,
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
    sendsWait: false,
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
    admit: () => ({ target: { kind: 'local' }, fence: 1, write, mutate }),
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
  view.rerender({ ...args, isWorking: true, sendsWait: true })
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

function startPendingQueuedSend(sessionId: string, text: string, issued = false) {
  const entry = takeStructuredAgentSessionSendSlot({
    sessionId,
    text,
    delivery: 'queue-if-active'
  })!
  beginSend(entry, { kind: 'local' })
  if (issued) {
    updateStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId, { issued: true })
  }
  return entry
}

function pendingQueueArgs(
  sessionId: string,
  mutateFn: Args['mutate'],
  sending = getStructuredAgentSessionPendingSends(sessionId)
): Args {
  return {
    enabled: true,
    queuedMessages: [],
    queuePause: null,
    submissions: [],
    hasPendingPrompt: false,
    isWorking: true,
    sendsWait: true,
    steerInterrupts: false,
    stopping: false,
    transcriptShown: true,
    sending,
    composerScopeKey: undefined,
    editTransport: {
      target: { kind: 'local' },
      sessionId,
      capable: false,
      write: dropped
    },
    admit: () => ({ target: { kind: 'local' }, fence: 1, write: dropped, mutate: mutateFn }),
    capturePresentation: () => () => true,
    mutate: mutateFn
  }
}

it('arms Send now on an unacknowledged queued row, fires once on recorded, and skips returned/dropped/unconfirmed', async () => {
  const sessionId = 'session-arm-send'
  const calls: { method: string; messageId: unknown }[] = []
  const mutateSpy: Args['mutate'] = async (method, _fp, fields: Record<string, unknown>) => {
    calls.push({ method, messageId: fields.messageId })
    return null
  }
  const toastError = vi.spyOn(toast, 'error').mockImplementation(() => '')

  // Recorded: headSendableQueuedMessageCard includes sending, steerHead arms, duplicate press is ignored, recorded fires once.
  const recordedEntry = startPendingQueuedSend(sessionId, 'first')
  const view = renderHook(useStructuredAgentSessionQueuedMessages, {
    initialProps: pendingQueueArgs(sessionId, mutateSpy)
  })
  expect(headSendableQueuedMessageCard(view.result.current.cards, true)?.messageId).toBe(
    recordedEntry.clientMessageId
  )
  expect(view.result.current.steerHead).toBeDefined()

  await act(async () => {
    expect(view.result.current.steerHead!()).toBe(true)
    void view.result.current.steer(recordedEntry.clientMessageId)
  })
  expect(view.result.current.pending(recordedEntry.clientMessageId)).toBe('send')
  expect(calls).toEqual([])

  await act(async () => {
    finish(recordedEntry, 'recorded')
    await Promise.resolve()
  })
  expect(calls).toEqual([
    { method: 'agentSession.queuedMessageSend', messageId: recordedEntry.clientMessageId }
  ])
  expect(view.result.current.pending(recordedEntry.clientMessageId)).toBeNull()

  // Returned: never issues queuedMessageSend and releases inFlight.
  const returnedEntry = startPendingQueuedSend(sessionId, 'returned')
  view.rerender(pendingQueueArgs(sessionId, mutateSpy))
  await act(async () => {
    void view.result.current.steer(returnedEntry.clientMessageId)
  })
  expect(view.result.current.pending(returnedEntry.clientMessageId)).toBe('send')
  await act(async () => {
    handBack(returnedEntry, null)
    await Promise.resolve()
  })
  expect(calls).toHaveLength(1)
  expect(view.result.current.pending(returnedEntry.clientMessageId)).toBeNull()

  // Dropped: never issues queuedMessageSend and releases inFlight.
  const droppedEntry = startPendingQueuedSend(sessionId, 'dropped')
  view.rerender(pendingQueueArgs(sessionId, mutateSpy))
  await act(async () => {
    void view.result.current.steer(droppedEntry.clientMessageId)
  })
  await act(async () => {
    dropStructuredAgentSessionSends(sessionId)
    await Promise.resolve()
  })
  expect(calls).toHaveLength(1)
  expect(view.result.current.pending(droppedEntry.clientMessageId)).toBeNull()

  // Unconfirmed: never issues queuedMessageSend, releases inFlight, and shows the unconfirmed notice.
  const unconfirmedEntry = startPendingQueuedSend(sessionId, 'unconfirmed', true)
  view.rerender(pendingQueueArgs(sessionId, mutateSpy))
  await act(async () => {
    void view.result.current.steer(unconfirmedEntry.clientMessageId)
  })
  await act(async () => {
    retainUnconfirmed(unconfirmedEntry)
    await Promise.resolve()
  })
  expect(calls).toHaveLength(1)
  expect(view.result.current.pending(unconfirmedEntry.clientMessageId)).toBeNull()
  expect(toastError).toHaveBeenCalledTimes(1)
})

it('deletes an unissued pending send locally and waits for recorded before deleting an issued one', async () => {
  const sessionId = 'session-arm-delete'
  const calls: { method: string; messageId: unknown }[] = []
  const mutateSpy: Args['mutate'] = async (method, _fp, fields: Record<string, unknown>) => {
    calls.push({ method, messageId: fields.messageId })
    return null
  }

  // Unissued: cancelled locally without issuing queuedMessageDelete.
  const unissued = startPendingQueuedSend(sessionId, 'not-sent-yet', false)
  const view = renderHook(useStructuredAgentSessionQueuedMessages, {
    initialProps: pendingQueueArgs(sessionId, mutateSpy)
  })
  await act(async () => {
    await view.result.current.remove(unissued.clientMessageId)
  })
  expect(calls).toEqual([])
  expect(getStructuredAgentSessionPendingSends(sessionId)).toEqual([])
  expect(view.result.current.pending(unissued.clientMessageId)).toBeNull()

  // Issued: holds delete inFlight until recorded, then issues queuedMessageDelete once.
  const issued = startPendingQueuedSend(sessionId, 'already-on-wire', true)
  view.rerender(pendingQueueArgs(sessionId, mutateSpy))
  await act(async () => {
    void view.result.current.remove(issued.clientMessageId)
  })
  expect(view.result.current.pending(issued.clientMessageId)).toBe('delete')
  expect(calls).toEqual([])

  await act(async () => {
    finish(issued, 'recorded', undefined, 'queued')
    await Promise.resolve()
  })
  expect(calls).toEqual([
    { method: 'agentSession.queuedMessageDelete', messageId: issued.clientMessageId }
  ])
  expect(view.result.current.pending(issued.clientMessageId)).toBeNull()
})

it('keeps Send all waiting behind a send of unknown outcome even when it could join the running turn', () => {
  const sessionId = 'unconfirmed-live'
  const lost = startPendingQueuedSend(sessionId, 'lost-reply', true)
  retainUnconfirmed(lost)
  const queued = messages.slice(0, 2)
  const args: Args = {
    ...pendingQueueArgs(sessionId, mutate),
    batchCurrent: true,
    queuedMessages: queued,
    turnId: 'turn-1'
  }
  const view = renderHook(useStructuredAgentSessionQueuedMessages, { initialProps: args })
  expect(view.result.current.sendAll?.block).toBe('working')

  // The host's row for that send resolves the doubt, and the batch may join the turn.
  view.rerender({
    ...args,
    submissions: [
      {
        clientMessageId: lost.clientMessageId,
        fence: 1,
        payloadFingerprint: 'fp',
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null,
        submittedAt: 1,
        resolvedAt: 1
      }
    ]
  })
  expect(view.result.current.sendAll).toBeDefined()
  expect(view.result.current.sendAll?.block).toBeUndefined()
})

it('keeps a queued send drawn between the host reply and the list that holds its card', () => {
  const sessionId = 'reply-before-list'
  const entry = startPendingQueuedSend(sessionId, 'next', true)
  const view = renderHook(useStructuredAgentSessionQueuedMessages, {
    initialProps: pendingQueueArgs(sessionId, mutate)
  })
  const drawn = () => view.result.current.cards.map((card) => card.messageId)

  finish(entry, 'recorded', { phase: 'recorded', recordedDisposition: 'queued' }, 'queued')
  view.rerender(pendingQueueArgs(sessionId, mutate))
  expect(drawn()).toEqual([entry.clientMessageId])

  view.rerender({
    ...pendingQueueArgs(sessionId, mutate),
    queuedMessages: [{ ...messages[1], messageId: entry.clientMessageId }]
  })
  expect(drawn()).toEqual([entry.clientMessageId])
})

it('never deletes the queue with a click left over from a Resume that went away', () => {
  // The test DOM has no layout: Resume, the only element measured, always reports this area.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 10, 80, 24))
  const onClearAll = vi.fn()
  const header = (limitHeld: boolean, queuePending: 'resume' | null = null) => (
    <NativeChatQueueHeader
      foldRef={null}
      count={2}
      attentionCaption={null}
      pause={{ reason: 'stopped' }}
      limit={null}
      limitHeld={limitHeld}
      queuePending={queuePending}
      clearable
      clearCapable
      expanded
      listId="queue"
      onToggle={() => {}}
      onClearAll={onClearAll}
      resumeHeld={false}
      onResume={() => {}}
    />
  )
  const view = render(header(false))
  const clearAll = () => view.getByRole('button', { name: 'Clear all' })
  const still = { clientX: 140, clientY: 20 }
  const resumeGoes = () => {
    view.rerender(header(true))
    fireEvent.pointerOver(clearAll(), still)
  }

  fireEvent.pointerMove(view.getByRole('button', { name: 'Resume' }), still)
  resumeGoes()
  fireEvent.click(clearAll(), { ...still, detail: 1 })
  expect(onClearAll).not.toHaveBeenCalled()
  // Enter and Space click with no detail; a screen reader clicks the button's center.
  fireEvent.click(clearAll(), { detail: 0 })
  expect(onClearAll).toHaveBeenCalledTimes(1)
  fireEvent.click(clearAll(), { clientX: 130, clientY: 22, detail: 1 })
  expect(onClearAll).toHaveBeenCalledTimes(2)
  fireEvent.pointerMove(clearAll(), { clientX: 90, clientY: 20 })
  fireEvent.click(clearAll(), { clientX: 90, clientY: 20, detail: 1 })
  expect(onClearAll).toHaveBeenCalledTimes(3)

  // Pressed: Resume greys out and takes no pointer events, so only the header sees them.
  view.rerender(header(false, 'resume'))
  fireEvent.pointerMove(clearAll(), still)
  resumeGoes()
  fireEvent.click(clearAll(), { ...still, detail: 1 })
  expect(onClearAll).toHaveBeenCalledTimes(3)
  fireEvent.pointerLeave(clearAll())
  fireEvent.click(clearAll(), { ...still, detail: 1 })
  expect(onClearAll).toHaveBeenCalledTimes(4)
})
