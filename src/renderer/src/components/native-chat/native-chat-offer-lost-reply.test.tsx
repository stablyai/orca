// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BOTS_OFFER_ANSWER_CLAIM_RUNTIME_CAPABILITY,
  BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import {
  withBotOfferAnswer,
  type BotOfferAnswer,
  type BotOfferAnswerClaim,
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
    /** Why the call failed before it left this window, such as the server's compatibility check. */
    preflight: Error | null
    refusedClaims: number
    updateCalls: number
    atomic: boolean
    publishedBots: { id: string; offerAnswers?: BotOfferAnswer[] }[]
    holdSend: (() => void) | null
    holdNextSend: boolean
    toasts: number
    toast: string
  } => ({
    answers: [],
    told: [],
    lose: false,
    failure: null,
    refusal: null,
    preflight: null,
    refusedClaims: 0,
    updateCalls: 0,
    atomic: false,
    publishedBots: [],
    holdSend: null,
    holdNextSend: false,
    toasts: 0,
    toast: ''
  })
)
vi.mock('@/lib/bot-catalog', () => ({
  useCardBot: () => ({
    bot: { id: 'bot', offerAnswers: host.answers },
    ref: { hostId: 'server', id: 'bot' }
  }),
  publishBot: (_hostId: string, bot: { id: string; offerAnswers?: BotOfferAnswer[] }) => {
    host.publishedBots.push(bot)
    host.answers = bot.offerAnswers ?? []
  },
  updateBot: async (_ref: unknown, updates: { offerAnswer: BotOfferAnswerUpdate }) => {
    host.updateCalls++
    try {
      host.answers = withBotOfferAnswer(host.answers, updates.offerAnswer)
    } catch (error) {
      host.refusedClaims++
      throw error
    }
  }
}))
vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: async (
    _ref: unknown,
    _method: string,
    params: { text: string; offerAnswer?: BotOfferAnswerClaim },
    options?: { beforeSend?: () => void }
  ) => {
    if (host.preflight) {
      throw host.preflight
    }
    options?.beforeSend?.()
    if (host.refusal) {
      throw host.refusal
    }
    if (host.holdNextSend) {
      host.holdNextSend = false
      await new Promise<void>((resolve) => {
        host.holdSend = resolve
      })
    }
    if (params.offerAnswer) {
      try {
        host.answers = withBotOfferAnswer(host.answers, params.offerAnswer)
      } catch {
        host.refusedClaims++
        return {
          sent: false,
          alreadyAnswered: true,
          bot: { id: 'bot', offerAnswers: host.answers }
        }
      }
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
    return params.offerAnswer
      ? { sent: true, bot: { id: 'bot', offerAnswers: host.answers } }
      : { sent: true }
  }
}))
vi.mock('../bots/bot-host-capability', () => ({
  botHostTakes: (_bot: unknown, capability: string) =>
    capability === BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY ||
    (host.atomic && capability === BOTS_OFFER_ANSWER_CLAIM_RUNTIME_CAPABILITY)
}))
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
  host.preflight = null
  host.refusedClaims = 0
  host.updateCalls = 0
  host.atomic = false
  host.publishedBots = []
  host.holdSend = null
  host.holdNextSend = false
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

it('lets the card be pressed again when the call fails before it leaves for the server', async () => {
  // The same plain runtime error after sending keeps the card answered; before sending, nothing reached the server.
  host.preflight = failure('runtime_error', 'read ECONNRESET')
  press()
  await vi.waitFor(() => expect(host.answers).toEqual([{ cardId: 'card' }]))
  await vi.waitFor(() => expect(host.toasts).toBe(1))
  expect(host.toast).not.toMatch(/may already have it/)
  host.preflight = null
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

it('uses one atomic bots.offer.answer RPC without bots.update on capable hosts and suppresses duplicate in-flight dismiss clicks', async () => {
  host.atomic = true
  host.holdNextSend = true
  const { result } = renderHook(() => useNativeChatOffer('bot', 'card'), { wrapper })

  result.current.dismiss()
  result.current.dismiss()

  await vi.waitFor(() => expect(host.holdSend).not.toBeNull())
  expect(host.updateCalls).toBe(0)
  host.holdSend?.()

  await vi.waitFor(() => expect(host.publishedBots).toHaveLength(1))
  expect(host.updateCalls).toBe(0)
  expect(host.told).toEqual(['Dismiss'])
  expect(host.answers).toEqual([{ cardId: 'card', dismissed: true }])
})

it('does not drop a distinct again=true follow-up answer while an earlier sent RPC is still in flight', async () => {
  const { result } = renderHook(() => useNativeChatOffer('bot', 'card'), { wrapper })
  const first = Promise.withResolvers<void>()
  let started = false
  const delivered: string[] = []

  result.current.answer(
    async () => {
      started = true
      await first.promise
      delivered.push('a@x.com')
      return true
    },
    ['a@x.com'],
    false
  )
  await vi.waitFor(() => expect(started).toBe(true))

  // Distinct Google follow-up arrives before the first sent RPC settles.
  result.current.answer(
    async () => {
      delivered.push('b@x.com')
      return true
    },
    ['b@x.com'],
    true
  )
  await vi.waitFor(() => expect(delivered).toContain('b@x.com'))

  first.resolve()
  await vi.waitFor(() => expect(delivered).toEqual(['b@x.com', 'a@x.com']))
  expect(host.answers).toEqual([{ cardId: 'card', sent: { chosen: ['b@x.com'] } }])
})
