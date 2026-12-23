import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureWords } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { structuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import {
  useMobileStructuredSends,
  type MobileStructuredSends
} from '../../composer/delivery/use-mobile-structured-sends'
import { useMobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'
import type * as QueueBatch from '../../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'

// Counts offers built, payloads built and cache releases at the shared offer's boundary.
const counts = vi.hoisted(() => ({ offers: 0, builds: 0, clears: 0 }))
vi.mock(
  '../../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch',
  async (importOriginal) => {
    const actual = await importOriginal<typeof QueueBatch>()
    return {
      ...actual,
      createQueueBatchOffer: () => {
        const inner = actual.createQueueBatchOffer()
        const seen = new WeakMap<object, ReturnType<typeof inner>>()
        const offer = (...input: Parameters<typeof inner>) => {
          const result = inner(...input)
          let counted = seen.get(result)
          if (!counted) {
            counts.offers += 1
            const build = result.buildBatch
            const countedBuild = () => {
              counts.builds += 1
              return build!()
            }
            counted = build
              ? {
                  buildBatch: countedBuild,
                  get batch() {
                    return countedBuild()
                  }
                }
              : result
            seen.set(result, counted)
          }
          return counted
        }
        return Object.assign(offer, {
          clear: () => {
            counts.clears += 1
            return inner.clear()
          }
        })
      }
    }
  }
)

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
vi.mock('../../composer/drafts/mobile-native-chat-draft-persistence', () => ({
  saveMobileNativeChatDraft: () => {}
}))
vi.mock('../../composer/drafts/mobile-native-chat-draft-store', () => ({
  returnMobileNativeChatInFlightSend: () => {}
}))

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
  vi.useRealTimers()
  Object.assign(counts, { offers: 0, builds: 0, clears: 0 })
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

function queue(count: number, revision = 'rev', extra: Partial<AgentSessionQueuedMessage> = {}) {
  return Array.from({ length: count }, (_, position): AgentSessionQueuedMessage => ({
    messageId: `m${position}`,
    position,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `note ${position}` }] },
    ...(position === 0 ? { batchRevision: revision } : {}),
    ...(position === 1 ? extra : {})
  }))
}

function liveArgs(sent: unknown[]): Args {
  return {
    sessionKey: 'paired-chat',
    sessionId: 'chat',
    client: null,
    chatActive: true,
    enabled: true,
    editCapable: false,
    transcriptShown: false,
    queueCurrent: true,
    queuedMessages: queue(2),
    queuePause: null,
    submissions: [],
    appendComposerText: undefined,
    onSendError: () => {},
    batchCapable: true,
    batchLiveCapable: structuredAgentSessionHostSupport([
      'agent-session.queue-batch.v1',
      'agent-session.queue-batch-live.v1'
    ]).queueBatchLive,
    batchWorking: true,
    agentWorking: true,
    chatAgent: 'claude',
    mutate: async (_method, _fingerprint, fields) => {
      sent.push(fields.batch)
      return { status: 'rejected' }
    }
  }
}

// Each render hands over fresh objects for the same running turn, as a streamed update does.
function turn(fields: Partial<NonNullable<Args['batchTurn']>> & { sending?: boolean } = {}) {
  const { sending = false, ...rest } = fields
  return {
    turnId: 'turn-7',
    queueSendsNext: false,
    sendsOut: { sending: () => sending },
    sends: { unconfirmed: false, hasUnconfirmed: () => false },
    ...rest
  }
}

function reply(index: number, text: string): AgentJournalRenderItem {
  return {
    itemId: `item-${index}`,
    revision: 1,
    sequence: index,
    observedAt: 0,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  }
}

function signInFailure(index: number): AgentJournalRenderItem {
  return {
    itemId: `item-${index}`,
    revision: 1,
    sequence: index,
    observedAt: 0,
    body: {
      kind: 'status',
      ...agentSessionFailureWords({ kind: 'notSignedIn' }, { surface: 'row' })
    }
  }
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => `m${index}`)

it('joins the running turn on capable hosts and waits on unconfirmed sends or older hosts', async () => {
  const sent: unknown[] = []
  const args = liveArgs(sent)
  const live = (await show({ ...args, batchTurn: turn() })).sendAll!
  expect(live.block).toBeUndefined()
  await live.send()
  expect(sent.at(-1)).toEqual({ liveTurnId: 'turn-7', revision: 'rev', messageIds: ids(2) })

  // An unknown earlier send may already be in the turn; the queue about to drain or an older host waits.
  const unconfirmed = turn({ sends: { unconfirmed: true, hasUnconfirmed: () => true } })
  expect((await show({ ...args, batchTurn: unconfirmed })).sendAll?.block).toBe('working')
  expect((await show({ ...args, batchTurn: turn({ queueSendsNext: true }) })).sendAll?.block).toBe(
    'working'
  )
  const older = { ...args, batchLiveCapable: false, batchTurn: turn() }
  expect((await show(older)).sendAll?.block).toBe('working')
  const idle = (await show({ ...older, batchWorking: false, agentWorking: false })).sendAll!
  expect(idle.block).toBeUndefined()
  await idle.send()
  expect(sent.at(-1)).toEqual({ revision: 'rev', messageIds: ids(2) })
})

it('refuses a live batch without building or sending when a composer send starts after render', async () => {
  const sent: unknown[] = []
  let sending = false
  const live = (
    await show({
      ...liveArgs(sent),
      batchTurn: turn({ sendsOut: { sending: () => sending } })
    })
  ).sendAll!
  expect(live.block).toBeUndefined()
  sending = true
  expect(await live.send()).toBe(false)
  expect([counts.builds, sent]).toEqual([0, []])
})

it('refuses a live batch without building or sending when an unconfirmed send is held before commit', async () => {
  vi.useFakeTimers()
  const sent: unknown[] = []
  let sends!: MobileStructuredSends
  let queued!: ReturnType<typeof useMobileStructuredQueuedMessageControls>
  const sendsOut = { sending: () => false }
  function LiveChat(args: Args): null {
    sends = useMobileStructuredSends({
      sessionKey: args.sessionKey,
      sessionId: args.sessionId,
      submissions: args.submissions,
      queuedMessages: args.queuedMessages,
      onSendError: args.onSendError
    })
    queued = useMobileStructuredQueuedMessageControls({
      ...args,
      batchTurn: { turnId: 'turn-7', queueSendsNext: false, sendsOut, sends }
    })
    return null
  }
  const base = liveArgs(sent)
  await act(async () => {
    view = create(createElement(LiveChat, base))
  })
  const live = queued.sendAll!
  expect(live.block).toBeUndefined()
  // Streamed re-renders keep the same sendAll callback identity.
  await act(async () => {
    view!.update(createElement(LiveChat, { ...base }))
  })
  expect(queued.sendAll!.send).toBe(live.send)

  let accepted: boolean | undefined
  await act(async () => {
    sends.holdUnconfirmed('lost', () => {})
    accepted = await live.send()
  })
  expect([accepted, counts.builds, sent]).toEqual([false, 0, []])
  expect(queued.sendAll?.block).toBe('working')
})

it.each([51, 510])(
  'builds no payload while disabled or streaming with %i cards, and lets a drained queue go',
  async (count) => {
    const sent: unknown[] = []
    const args = { ...liveArgs(sent), queuedMessages: queue(count) }
    // This phone's own send is out while a newer queue revision arrives.
    await show({ ...args, batchTurn: turn({ sending: true }) })
    const busy = (
      await show({
        ...args,
        queuedMessages: queue(count, 'rev-2'),
        batchTurn: turn({ sending: true })
      })
    ).sendAll!
    expect(busy.block).toBe('working')
    expect(await busy.send()).toBe(false)
    expect([counts.builds, sent]).toEqual([0, []])

    // A returned card reads the transcript; 100 text-only frames keep the cards and the offer.
    const returned = queue(count, 'rev-3', { state: 'returned' })
    const frame = (text: string) => ({
      ...args,
      queuedMessages: returned,
      batchTurn: turn(),
      journalItems: [reply(0, text)]
    })
    const first = await show(frame('a'))
    const offers = counts.offers
    for (let update = 0; update < 100; update += 1) {
      const next = await show(frame(`a${update}`))
      expect(next.cards).toBe(first.cards)
    }
    expect([counts.offers - offers, counts.builds]).toEqual([0, 0])
    await first.sendAll!.send()
    expect(counts.builds).toBe(1)
    expect(sent).toEqual([{ liveTurnId: 'turn-7', revision: 'rev-3', messageIds: ids(count) }])

    // Drained, disabled or another chat without a batch: the cached queue is released.
    for (const gone of [
      { ...args, queuedMessages: queue(1, 'rev-4'), batchTurn: turn() },
      { ...args, batchCapable: false, batchTurn: turn() },
      { ...args, sessionKey: 'other', sessionId: 'other', queuedMessages: null, batchTurn: turn() }
    ]) {
      await show(args)
      const clears = counts.clears
      expect((await show(gone)).sendAll).toBeUndefined()
      expect(counts.clears).toBeGreaterThan(clears)
    }
    const reopened = (
      await show({ ...args, queuedMessages: queue(count, 'rev-5'), batchTurn: turn() })
    ).sendAll!
    await reopened.send()
    expect(sent.at(-1)).toEqual({ liveTurnId: 'turn-7', revision: 'rev-5', messageIds: ids(count) })
  }
)

it.each([51, 510])(
  'reads a returned card’s %i transcript items only when the transcript changes',
  async (count) => {
    let reads = 0
    const transcript = (text: string, failure?: boolean) => {
      const items = Array.from({ length: count }, (_, index) =>
        failure && index === count - 1 ? signInFailure(index) : reply(index, text)
      )
      return new Proxy(items, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            reads += 1
          }
          return Reflect.get(target, key, receiver)
        }
      })
    }
    const args = {
      ...liveArgs([]),
      queuedMessages: queue(2, 'rev', { state: 'returned' }),
      batchTurn: turn(),
      journalItems: transcript('a')
    }
    const first = await show(args)
    reads = 0
    for (let update = 0; update < 100; update += 1) {
      expect((await show({ ...args, batchTurn: turn() })).cards).toBe(first.cards)
    }
    expect(reads).toBe(0)
    // Streamed text is read once and keeps the cards; a new failure changes them.
    expect((await show({ ...args, journalItems: transcript('ab') })).cards).toBe(first.cards)
    expect(reads).toBe(count)
    const failed = await show({ ...args, journalItems: transcript('ab', true) })
    expect(failed.cards).not.toBe(first.cards)
  }
)
