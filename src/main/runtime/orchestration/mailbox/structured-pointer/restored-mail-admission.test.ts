import { afterEach, expect, it, vi } from 'vitest'
import { allowBotChatRestartWake, wakeStructuredMailQueue } from './restored-mail-admission'

const SESSION = 'bot-chat'
const MAILBOX = `orca_session_id:${SESSION}`

afterEach(() => allowBotChatRestartWake(null))

const AGENT_MAIL = { body: { from: { kind: 'agent', orchestration: { message: 'mail-notice' } } } }

/** A released bot chat restart-held with one card of agent mail, unless a case says otherwise. */
function botChat(
  journalHolds: {
    pending?: { origin: string; source?: { kind: string } }[]
    cut?: unknown
    pauses?: string[]
    cards?: unknown[]
  } = {},
  duringOpen = () => {}
) {
  const { pending = [], cut = null, pauses = ['restarted'], cards = [AGENT_MAIL] } = journalHolds
  const steps: string[] = []
  const writes: unknown[] = []
  const journal = {
    queuedMessages: {
      pauses: async () => pauses.map((reason) => ({ reason })),
      list: async () => cards
    },
    reads: { pendingSubmissions: async () => pending, orcaStopCut: async () => cut },
    write: async (operation: unknown) => {
      steps.push('lift')
      writes.push(operation)
    }
  }
  const wakeQueuedMessages = Object.assign(
    vi.fn(() => steps.push('plain wake')),
    { andDeliver: vi.fn(async () => void steps.push('deliver')) }
  )
  const host = {
    deps: {
      store: {
        getRecord: () => ({
          lease: { claimStatus: 'released' },
          location: { workspaceId: 'w', executionHostId: null }
        }),
        isSessionExplicitlyClosed: () => false,
        getConversation: (): { currentFence: number } | null => ({ currentFence: 3 })
      }
    },
    conversation: async () => {
      duringOpen()
      steps.push('open')
      return { journal }
    },
    serialize: async <T>(_sessionId: string, task: () => Promise<T>) => {
      steps.push('lane')
      const result = await task()
      steps.push('lane end')
      return result
    },
    wakeQueuedMessages
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake serves every host member the wake reads.
  const wake = () => wakeStructuredMailQueue(host as never, SESSION, MAILBOX)
  return { steps, writes, wake, host }
}

it('lifts a bot chat restart hold on its lane after opening it, and delivers after the lane', async () => {
  allowBotChatRestartWake((sessionId) => sessionId === SESSION)
  const chat = botChat()
  await chat.wake()
  expect(chat.steps).toEqual(['open', 'lane', 'lift', 'lane end', 'deliver'])
  expect(chat.writes).toEqual([{ kind: 'queue-resume', fence: 3, onlyRestarted: true }])
})

it('attaches a cold reachable chat when wakeQueue asks for attachCold after the cut allowlist', async () => {
  // Allowlist installed, but this session is not restart-wake eligible → attachCold path.
  allowBotChatRestartWake(() => false)
  const chat = botChat({ pauses: [] })
  await wakeStructuredMailQueue(chat.host as never, SESSION, MAILBOX, { attachCold: true })
  expect(chat.steps).toEqual(['open', 'plain wake'])
  expect(chat.writes).toEqual([])
})

it('falls back to a plain wake for attachCold when the chat has no conversation record', async () => {
  allowBotChatRestartWake(() => false)
  const chat = botChat({ pauses: [] })
  chat.host.deps.store.getConversation = () => null
  await wakeStructuredMailQueue(chat.host as never, SESSION, MAILBOX, { attachCold: true })
  expect(chat.steps).toEqual(['plain wake'])
})

it('does not attachCold before the restart-cut allowlist is installed', async () => {
  const chat = botChat({ pauses: [] })
  await wakeStructuredMailQueue(chat.host as never, SESSION, MAILBOX, { attachCold: true })
  expect(chat.steps).toEqual(['plain wake'])
})

it('does not attachCold a closed chat', async () => {
  allowBotChatRestartWake(() => false)
  const chat = botChat({ pauses: [] })
  chat.host.deps.store.isSessionExplicitlyClosed = () => true
  await wakeStructuredMailQueue(chat.host as never, SESSION, MAILBOX, { attachCold: true })
  expect(chat.steps).toEqual(['plain wake'])
})

it.each([
  ['a pending host send', { pending: [{ origin: 'host' }] }],
  ['a pending person send', { pending: [{ origin: 'client' }] }],
  [
    'a pending agent send its cut may have rolled back',
    { pending: [{ origin: 'host', source: { kind: 'agent' } }] }
  ],
  ['an Orca stop cut', { cut: { turnItemId: 'cut-turn' } }],
  ['a person Stop', { pauses: ['stopped', 'restarted'] }],
  ['a /clear', { pauses: ['cleared', 'restarted'] }],
  ['a failed turn', { pauses: ['failed', 'restarted'] }],
  ['a card a person queued', { cards: [AGENT_MAIL, { body: { from: { kind: 'user' } } }] }]
])('only wakes a bot chat plainly while it holds %s', async (_case, journalHolds) => {
  allowBotChatRestartWake((sessionId) => sessionId === SESSION)
  const chat = botChat(journalHolds)
  await chat.wake()
  expect(chat.steps).toEqual(['open', 'lane', 'lane end', 'plain wake'])
  expect(chat.writes).toEqual([])
})

it('rechecks the bot chat on its lane, so a bot paused during the open is not woken', async () => {
  allowBotChatRestartWake((sessionId) => sessionId === SESSION)
  const chat = botChat({}, () => allowBotChatRestartWake(() => false))
  await chat.wake()
  expect(chat.steps).toEqual(['open', 'lane', 'lane end', 'plain wake'])
  expect(chat.writes).toEqual([])
})

it('opens no journal for a bot chat before this start knows what the last run cut', async () => {
  const chat = botChat()
  await chat.wake()
  expect(chat.steps).toEqual(['plain wake'])
})
