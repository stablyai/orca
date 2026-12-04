// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../../../../../shared/agent-session/bot-request-mail.test-fixture'

const rpc = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc.call }))

const { rememberBotRequestMailChat, useBotRequestMail } = await import('./use-bot-request-mail')

let next = 0
// Each case reads its own message, so no host answer carries over.
function mail(purpose: 'question' | 'status' = 'question') {
  next += 1
  return botRequestMailFixture({ purpose, messageId: `msg_case_${next}` })
}

function read(message: ReturnType<typeof mail>, sessionId = BOT_REQUEST_FIXTURE_CHAT) {
  return renderHook(() =>
    useBotRequestMail(message.blocks, message.from, false, { kind: 'local' }, sessionId)
  )
}

beforeEach(() => {
  vi.useRealTimers()
  rpc.call.mockReset()
})

it('shows the request once the host holds it for this chat', async () => {
  const message = mail()
  rpc.call.mockResolvedValue({
    outcome: null,
    answer: null,
    mailIds: [],
    chatId: BOT_REQUEST_FIXTURE_CHAT
  })
  const { result } = read(message)
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current?.purpose).toBe('question'))
  expect(rpc.call).toHaveBeenCalledWith({ kind: 'local' }, 'bots.request.outcome', {
    messageId: message.id
  })
})

it('leaves the mail as it is when the host holds no such request for this chat', async () => {
  for (const reading of [
    // Another chat's request, an unknown message, and a host from before chats were named.
    { outcome: null, answer: null, mailIds: [], chatId: 'another-chat' },
    { outcome: null, answer: null, mailIds: [], chatId: null },
    { outcome: null, answer: null, mailIds: [] }
  ]) {
    rpc.call.mockResolvedValueOnce(reading)
    const { result } = read(mail())
    await waitFor(() => expect(rpc.call).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toBeNull()
    rpc.call.mockClear()
  }
})

it('leaves the mail as it is when the host cannot be read', async () => {
  rpc.call.mockRejectedValue(new Error('offline'))
  const { result } = read(mail())
  await waitFor(() => expect(rpc.call).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(result.current).toBeNull()
})

it('asks the host nothing about an FYI or outside a chat', () => {
  expect(read(mail('status')).result.current).toBeNull()
  const message = mail()
  const { result } = renderHook(() =>
    useBotRequestMail(message.blocks, message.from, false, { kind: 'local' }, undefined)
  )
  expect(result.current).toBeNull()
  expect(rpc.call).not.toHaveBeenCalled()
})

it('keeps a shown request when later answers fill the cache', async () => {
  rpc.call.mockResolvedValue({
    outcome: null,
    answer: null,
    mailIds: [],
    chatId: BOT_REQUEST_FIXTURE_CHAT
  })
  const { result } = read(mail())
  await waitFor(() => expect(result.current?.purpose).toBe('question'))
  act(() => {
    for (let index = 0; index < 600; index++) {
      rememberBotRequestMailChat(
        { kind: 'local' },
        BOT_REQUEST_FIXTURE_CHAT,
        `msg_later_${index}`,
        null
      )
    }
  })
  expect(result.current?.purpose).toBe('question')
})
