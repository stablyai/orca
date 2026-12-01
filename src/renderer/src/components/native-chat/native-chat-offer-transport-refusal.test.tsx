// @vitest-environment happy-dom
// A card answer to a paired server through the real call path: its compatibility check, then the
// desktop or web transport. Only the transport's answer is stubbed.
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  withBotOfferAnswer,
  type BotOfferAnswer,
  type BotOfferAnswerUpdate
} from '../../../../shared/bots/bot-offer-answers'
import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { RuntimeRpcCallQueueOverloadError } from '../../../../shared/remote-runtime/rpc/runtime-rpc-call-queue'
import { BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useNativeChatOffer } from './NativeChatOfferActions'
import {
  NativeChatBotKickoffContext,
  type NativeChatBotKickoffView
} from './native-chat-bot-kickoff-view'

type Answer = (method: string) => Promise<unknown>

const card = vi.hoisted(
  (): { answers: BotOfferAnswer[]; refusedClaims: number; toasts: string[] } => ({
    answers: [],
    refusedClaims: 0,
    toasts: []
  })
)
vi.mock('@/lib/bot-catalog', () => ({
  useCardBot: () => ({
    bot: { id: 'bot', offerAnswers: card.answers },
    ref: { hostId: 'runtime:build-box', id: 'bot' }
  }),
  refreshBotHost: async () => {},
  updateBot: async (_ref: unknown, updates: { offerAnswer: BotOfferAnswerUpdate }) => {
    try {
      card.answers = withBotOfferAnswer(card.answers, updates.offerAnswer)
    } catch (error) {
      card.refusedClaims++
      throw error
    }
  }
}))
// Exercise the legacy v1 claim-then-send fallback path against older hosts.
vi.mock('../bots/bot-host-capability', () => ({
  botHostTakes: (_bot: unknown, capability: string) =>
    capability === BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY
}))
vi.mock('sonner', () => ({ toast: { error: (message: string) => card.toasts.push(message) } }))

let savedApi: unknown
/** Each `bots.offer.answer` call that reached the transport. */
let told = 0

function transport(status: Answer, answer: Answer): void {
  Reflect.set(window, 'api', {
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) => {
        if (method === 'status.get') {
          return status(method)
        }
        told++
        return answer(method)
      }
    }
  })
}

const compatible: Answer = async () => createCompatibleRuntimeStatusResponse('build-box')
const sent: Answer = async () => ({ ok: true, result: { sent: true }, _meta: { runtimeId: 'b' } })
const failed =
  (code: string, message: string): Answer =>
  async (method) => ({ id: method, ok: false, error: { code, message } })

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

beforeEach(() => {
  savedApi = window.api
})

afterEach(() => {
  Reflect.set(window, 'api', savedApi)
  clearRuntimeCompatibilityCache()
  card.answers = []
  card.refusedClaims = 0
  card.toasts = []
  told = 0
})

function press(): void {
  renderHook(() => useNativeChatOffer('bot', 'card'), { wrapper }).result.current.dismiss()
}

/** The first press failed; a second, once the server answers, tells the agent exactly once. */
async function pressAgainTellsOnce(): Promise<void> {
  transport(compatible, sent)
  told = 0
  press()
  // The claim lands before the call goes out, so wait for the call itself.
  await vi.waitFor(() => expect(told).toBe(1))
  expect(card.answers).toEqual([{ cardId: 'card', dismissed: true }])
  expect(card.refusedClaims).toBe(0)
}

it.each([
  [
    'desktop answers that the host stopped idle',
    failed(RUNTIME_IDLE_STOPPED_ERROR_CODE, RUNTIME_IDLE_STOPPED_MESSAGE)
  ],
  [
    'web throws that the host stopped idle',
    async () => {
      throw Object.assign(new Error(RUNTIME_IDLE_STOPPED_MESSAGE), {
        code: RUNTIME_IDLE_STOPPED_ERROR_CODE
      })
    }
  ],
  [
    'desktop answers that the call queue is full',
    failed('runtime_rpc_queue_overloaded', 'Remote runtime call queue is full.')
  ],
  [
    'web throws that the call queue is full',
    async () => {
      throw new RuntimeRpcCallQueueOverloadError('selector')
    }
  ]
] satisfies [string, Answer][])('gives the card back when %s', async (_case, answer) => {
  transport(compatible, answer)
  press()
  await vi.waitFor(() => expect(card.answers).toEqual([{ cardId: 'card' }]))
  expect(card.toasts).toHaveLength(1)
  expect(card.toasts[0]).not.toMatch(/may already have it/)
  await pressAgainTellsOnce()
})

it("gives the card back when the server's compatibility check fails before the answer is sent", async () => {
  transport(async () => {
    throw new Error('connect ECONNREFUSED')
  }, sent)
  press()
  await vi.waitFor(() => expect(card.answers).toEqual([{ cardId: 'card' }]))
  expect(told).toBe(0)
  await pressAgainTellsOnce()
})

it.each([
  ['a socket error', failed('runtime_error', 'read ECONNRESET')],
  ['a lost reply', failed('runtime_timeout', 'Timed out waiting for the remote Orca runtime.')],
  [
    'a thrown disconnect',
    async () => {
      throw new Error('Remote Orca runtime closed the connection.')
    }
  ]
] satisfies [string, Answer][])(
  'keeps the card answered after %s once sent',
  async (_c, answer) => {
    transport(compatible, answer)
    press()
    await vi.waitFor(() => expect(card.toasts).toHaveLength(1))
    expect(card.toasts[0]).toBe("Couldn't confirm the bot got this, but it may already have it.")
    expect(card.answers).toEqual([{ cardId: 'card', dismissed: true }])
    transport(compatible, sent)
    told = 0
    press()
    await vi.waitFor(() => expect(card.refusedClaims).toBe(1))
    expect(told).toBe(0)
  }
)
