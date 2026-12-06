import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { structuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import { useMobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'

vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'Update host' })
}))
vi.mock('./use-mobile-structured-queued-edit', () => ({
  useMobileStructuredQueuedEdit: () => ({ begin: async () => false, editor: undefined })
}))
vi.mock(
  '../../transcript/agent-messages/use-mobile-waiting-agent-mail-arrival-announcement',
  () => ({
    useMobileWaitingAgentMailArrivalAnnouncement: () => {}
  })
)

type Args = Parameters<typeof useMobileStructuredQueuedMessageControls>[0]
type Mounted = {
  update: (element: ReturnType<typeof createElement>) => void
  unmount: () => void
}
let view: Mounted | undefined
let controls: ReturnType<typeof useMobileStructuredQueuedMessageControls> | undefined

function Queue(args: Args): null {
  controls = useMobileStructuredQueuedMessageControls(args)
  return null
}

async function show(args: Args) {
  await act(async () => {
    const element = createElement(Queue, args)
    if (view) {
      view.update(element)
    } else {
      view = create(element)
    }
  })
  return controls!
}

afterEach(() => {
  act(() => view?.unmount())
  view = undefined
})

it('sends the paused online queue using host capability, membership and one retry identity', async () => {
  const messages: AgentSessionQueuedMessage[] = ['first', 'second'].map((messageId, position) => ({
    messageId,
    position,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: messageId }] },
    ...(position === 0 ? { batchRevision: 'phone-snapshot' } : {})
  }))
  const sent: { batch: unknown; operationId: string | undefined }[] = []
  const args: Args = {
    sessionKey: 'paired-chat',
    sessionId: 'chat',
    client: null,
    chatActive: true,
    enabled: true,
    editCapable: false,
    transcriptShown: false,
    queueCurrent: true,
    queuedMessages: messages,
    queuePause: { reason: 'stopped' },
    submissions: [],
    appendComposerText: undefined,
    onSendError: () => {},
    mutate: async (method, fingerprintMethod, fields, _show, operationId) => {
      expect(method).toBe('agentSession.queuedMessagesSendAll')
      expect(fingerprintMethod).toBe(method)
      sent.push({ batch: fields.batch, operationId })
      return { status: 'unknown' }
    }
  }
  const older = structuredAgentSessionHostSupport([])
  const newer = structuredAgentSessionHostSupport(['agent-session.queue-batch.v1'])
  expect((await show({ ...args, batchCapable: older.queueBatch })).sendAll).toBeUndefined()
  expect(
    (await show({ ...args, batchCapable: newer.queueBatch, batchWorking: true })).sendAll?.block
  ).toBe('working')
  const active = { ...args, batchCapable: newer.queueBatch }
  const paused = await show(active)
  expect(paused.sendAll?.block).toBeUndefined()
  const blocked = await show({
    ...active,
    queuedMessages: [{ ...messages[0]!, batchBlock: 'settings' }, messages[1]!]
  })
  expect(blocked.cards).toBe(paused.cards)
  expect(blocked.sendAll?.block).toBe('settings')
  const reopened = await show(active)
  expect(await reopened.sendAll?.send()).toBe(false)
  expect(await reopened.sendAll?.send()).toBe(false)
  expect(sent).toHaveLength(2)
  expect(sent[0]).toEqual({
    batch: { revision: 'phone-snapshot', messageIds: ['first', 'second'] },
    operationId: expect.any(String)
  })
  expect(sent[1]).toEqual(sent[0])
  expect(controls?.cards.map(({ messageId }) => messageId)).toEqual(['first', 'second'])
})
