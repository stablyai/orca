import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { structuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import {
  useMobileStructuredSends,
  type MobileStructuredSends
} from '../../composer/delivery/use-mobile-structured-sends'
import { useMobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'
import { mobileQueuedMessageCards } from './mobile-structured-queued-message-cards'
import { translate } from '../../../../i18n/mobile-i18n'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type * as QueueBatch from '#shared/agent-session/view/structured-agent-session-queue-batch'

// Counts offers built, payloads built and cache releases at the shared offer's boundary.
const counts = vi.hoisted(() => ({ offers: 0, builds: 0, clears: 0 }))
vi.mock(
  '#shared/agent-session/view/structured-agent-session-queue-batch',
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
    fence: 1,
    appendComposerText: undefined,
    onSendError: () => {},
    mutate: async (method, fingerprintMethod, fields: { batch?: unknown }, _show, operationId) => {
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
    fence: 1,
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
    mutate: async (_method, _fingerprint, fields: { batch?: unknown }) => {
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

it('attributes returned mobile queued cards via queuedMessageReturnedNotice without blaming the switched agent', () => {
  const antigravity = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
    surface: 'rejection',
    agentName: 'Antigravity'
  })
  const managedClaude = agentSessionFailureWords(
    agentSessionFailureFact('notSignedIn', { account: 'managed' }),
    { surface: 'rejection', agentName: 'Claude', provider: 'claude' }
  )
  const legacyReason =
    "Claude isn't signed in. Run `claude auth login`, or choose an account in Claude Accounts settings."
  const returned = (
    messageId: string,
    position: number,
    returnedReason: string | null,
    returnedRejection: AgentSessionQueuedMessage['returnedRejection'],
    extra: Partial<AgentSessionQueuedMessage> = {}
  ): AgentSessionQueuedMessage => ({
    messageId,
    position,
    state: 'returned',
    returnedReason,
    returnedRejection,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: messageId }] },
    ...extra
  })

  const cards = mobileQueuedMessageCards(
    [
      returned('ag-signed-out', 0, antigravity.reason, antigravity.rejection),
      returned('claude-managed', 1, managedClaude.reason, managedClaude.rejection),
      returned('legacy-with-reason', 2, legacyReason, { kind: 'notSignedIn' }),
      returned('legacy-no-reason', 3, null, { kind: 'notSignedIn' }),
      returned(
        'refused-switch',
        4,
        null,
        agentSessionFailureFact('agentSwitchFailed', {
          agentSwitch: { toAgent: 'codex', cause: 'unavailable' }
        })
      ),
      returned(
        'targeted-attachment',
        5,
        null,
        agentSessionFailureFact('attachmentInvalid', {
          attachment: { reason: 'tooMany', limit: 4 }
        }),
        { targetAgent: 'codex' }
      ),
      returned('stopped', 6, null, agentSessionFailureFact('cancelled'))
    ],
    [],
    translate,
    { agentName: 'Claude', chatAgent: 'claude' }
  )

  const captionById = Object.fromEntries(cards.map((card) => [card.messageId, card.caption]))
  expect(captionById['ag-signed-out']).toContain('Antigravity')
  expect(captionById['ag-signed-out']).not.toContain('Claude')
  expect(captionById['claude-managed']).toBe(
    "This Claude account isn't signed in. Sign in again in Claude Accounts settings."
  )
  expect(captionById['legacy-with-reason']).toBe(legacyReason)
  expect(captionById['legacy-no-reason']).toBe('The agent is not signed in.')
  expect(captionById['refused-switch']).toContain('Codex')
  expect(captionById['targeted-attachment']).toBe(
    'Codex accepts at most 4 images in one message, so this message was not sent.'
  )
  expect(captionById['stopped']).toBe('Stopped before it was sent')
})
