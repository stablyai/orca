// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  withBotOfferAnswer,
  type BotOfferAnswer,
  type BotOfferAnswerUpdate
} from '../../../../shared/bots/bot-offer-answers'
import { runtimeHostStatusFailure } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '@/runtime/rpc/calls/runtime-rpc-result'
import { useNativeChatOffer } from './NativeChatOfferActions'
import {
  NativeChatBotKickoffContext,
  type NativeChatBotKickoffView
} from './native-chat-bot-kickoff-view'

// The paired server's copy of the card answers, and what it told the agent.
const host = vi.hoisted(
  (): {
    answers: BotOfferAnswer[]
    told: string[]
    lose: boolean
    /** What the server answers instead of a reply, once it took the answer. */
    failure: RuntimeRpcCallError | null
    /** Why the answer never reached the server, or the server refused it before telling the agent. */
    refusal: Error | null
    refusedClaims: number
    toasts: number
    toast: string
  } => ({
    answers: [],
    told: [],
    lose: false,
    failure: null,
    refusal: null,
    refusedClaims: 0,
    toasts: 0,
    toast: ''
  })
)
vi.mock('@/lib/bot-catalog', () => ({
  useCardBot: () => ({
    bot: { id: 'bot', offerAnswers: host.answers },
    ref: { hostId: 'server', id: 'bot' }
  }),
  updateBot: async (_ref: unknown, updates: { offerAnswer: BotOfferAnswerUpdate }) => {
    try {
      host.answers = withBotOfferAnswer(host.answers, updates.offerAnswer)
    } catch (error) {
      host.refusedClaims++
      throw error
    }
  }
}))
vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: async (_ref: unknown, _method: string, params: { text: string }) => {
    if (host.refusal) {
      throw host.refusal
    }
    host.told.push(params.text)
    if (host.failure) {
      throw host.failure
    }
    if (host.lose) {
      // The server took the answer; its reply never came back.
      throw new RuntimeRpcCallError(
        runtimeHostStatusFailure(
          'runtime_timeout',
          'Timed out waiting for the remote Orca runtime to respond.'
        )
      )
    }
    return { sent: true }
  }
}))
vi.mock('../bots/bot-host-capability', () => ({ botHostTakes: () => true }))
vi.mock('sonner', () => ({
  toast: {
    error: (message: string) => {
      host.toasts++
      host.toast = message
    }
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only sessionId, send and sendBlockedReason.
const view = {
  sessionId: 'chat-1',
  send: async () => false,
  sendBlockedReason: () => undefined
} as unknown as NativeChatBotKickoffView
const wrapper = ({ children }: { children: ReactNode }) => (
  <NativeChatBotKickoffContext.Provider value={view}>
    {children}
  </NativeChatBotKickoffContext.Provider>
)

afterEach(() => {
  host.answers = []
  host.told = []
  host.lose = false
  host.failure = null
  host.refusal = null
  host.refusedClaims = 0
  host.toasts = 0
  host.toast = ''
})

function press(): void {
  renderHook(() => useNativeChatOffer('bot', 'card'), { wrapper }).result.current.dismiss()
}

it('tells the agent once when a card answer is sent', async () => {
  press()
  await vi.waitFor(() => expect(host.answers).toEqual([{ cardId: 'card', dismissed: true }]))
  expect(host.told).toHaveLength(1)
})

it('tells the agent once when the reply to a card answer is lost and the card is pressed again', async () => {
  host.lose = true
  press()
  await vi.waitFor(() => expect(host.toasts).toBe(1))
  host.lose = false
  press()
  await vi.waitFor(() => expect(host.refusedClaims).toBe(1))
  expect(host.told).toHaveLength(1)
})

const failure = (code: string, message: string) =>
  new RuntimeRpcCallError({ id: 'bots.offer.answer', ok: false, error: { code, message } })

it('tells the agent once when the connection drops with an error it does not name as lost', async () => {
  // A paired server's socket failure reaches the card as a plain runtime error.
  host.failure = failure('runtime_error', 'read ECONNRESET')
  press()
  await vi.waitFor(() => expect(host.toasts).toBe(1))
  // The card stays answered, so it says the bot may have it rather than try again.
  expect(host.toast).toBe("Couldn't confirm the bot got this, but it may already have it.")
  host.failure = null
  press()
  await vi.waitFor(() => expect(host.refusedClaims).toBe(1))
  expect(host.told).toHaveLength(1)
})

it.each([
  ['refused the answer', failure('invalid_argument', "That chat isn't one of this bot's.")],
  ['has bots turned off', failure('bots_disabled', 'Bots are turned off on this computer.')],
  ['changed before sending', new RuntimeConnectionChangedBeforeSendError('Connection changed.')]
])('lets the card be pressed again when the server %s', async (_case, refusal) => {
  host.refusal = refusal
  press()
  await vi.waitFor(() => expect(host.answers).toEqual([{ cardId: 'card' }]))
  await vi.waitFor(() => expect(host.toasts).toBe(1))
  expect(host.toast).not.toMatch(/may already have it/)
  host.refusal = null
  press()
  await vi.waitFor(() => expect(host.told).toHaveLength(1))
  expect(host.refusedClaims).toBe(0)
})

it('keeps a further answer when its reply is lost, so the same sign-in tells the agent nothing', async () => {
  host.answers = [{ cardId: 'card', sent: { chosen: ['me@x.com'] } }]
  renderHook(() => useNativeChatOffer('bot', 'card'), { wrapper }).result.current.answer(
    async () => {
      host.told.push('Use side@x.com')
      throw failure('runtime_timeout', 'Timed out waiting for the remote Orca runtime to respond.')
    },
    ['side@x.com'],
    true
  )
  await vi.waitFor(() => expect(host.toasts).toBe(1))
  // The Google card reads this as the account it added, so signing in to it again sends nothing.
  expect(host.answers).toEqual([{ cardId: 'card', sent: { chosen: ['side@x.com'] } }])
})

it('does not drop a subsequent again=true answer while an earlier send is still in flight', async () => {
  let resolveFirst!: (sent: boolean) => void
  const firstReply = new Promise<boolean>((resolve) => {
    resolveFirst = resolve
  })
  const { result } = renderHook(() => useNativeChatOffer('bot', 'card'), { wrapper })

  result.current.answer(
    async () => {
      host.told.push('Use first@x.com')
      return firstReply
    },
    ['first@x.com'],
    false
  )
  await vi.waitFor(() => expect(host.told).toEqual(['Use first@x.com']))

  result.current.answer(
    async () => {
      host.told.push('Use second@x.com')
      return true
    },
    ['second@x.com'],
    true
  )
  await vi.waitFor(() => expect(host.told).toEqual(['Use first@x.com', 'Use second@x.com']))
  expect(host.answers).toEqual([{ cardId: 'card', sent: { chosen: ['second@x.com'] } }])

  resolveFirst(true)
  await vi.waitFor(() => expect(result.current.pending).toBe(false))
})
