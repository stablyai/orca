// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../../../../../shared/agent-session/bot-request-mail.test-fixture'
import { botRequestMail } from '../../../../../../shared/agent-session/view/messages/bot-request-mail'

const rpc = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc.call }))

const { rememberBotRequestMailReading, useBotRequestMail } = await import('./use-bot-request-mail')

let next = 0
// Each case reads its own message, so no host answer carries over.
function mail(purpose: 'question' | 'status' = 'question', mailbox?: string) {
  next += 1
  return botRequestMailFixture({ purpose, messageId: `msg_case_${next}`, mailbox })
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
    chatId: BOT_REQUEST_FIXTURE_CHAT,
    admitted: true
  })
  const { result } = read(message)
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current?.purpose).toBe('question'))
  expect(rpc.call).toHaveBeenCalledWith({ kind: 'local' }, 'bots.request.outcome', {
    messageId: message.id
  })
})

it("shows a request a Run's coordinator read through the Run's mailbox", async () => {
  // The record names the Run's mailbox, so it names no chat.
  rpc.call.mockResolvedValue({
    outcome: null,
    answer: null,
    mailIds: [],
    chatId: null,
    admitted: true
  })
  const { result } = read(mail('question', 'run:run_docs'))
  await waitFor(() => expect(result.current?.mailbox).toBe('run:run_docs'))
})

it('leaves the mail as it is when the host holds no such request for this chat', async () => {
  for (const reading of [
    // An unknown message, and older hosts naming another chat's request, none, or no chat at all.
    { outcome: null, answer: null, mailIds: [], chatId: null, admitted: false },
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

it("leaves mail delivered to another chat's own mailbox as it is", async () => {
  rpc.call.mockResolvedValue({
    outcome: null,
    answer: null,
    mailIds: [],
    chatId: null,
    admitted: true
  })
  const { result } = read(mail('question', 'orca_session_id:33333333-3333-4333-8333-333333333333'))
  await waitFor(() => expect(rpc.call).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(result.current).toBeNull()
})

it('keeps a shown request when later answers fill the cache', async () => {
  rpc.call.mockResolvedValue({
    outcome: null,
    answer: null,
    mailIds: [],
    chatId: BOT_REQUEST_FIXTURE_CHAT,
    admitted: true
  })
  const { result } = read(mail())
  await waitFor(() => expect(result.current?.purpose).toBe('question'))
  act(() => {
    for (let index = 0; index < 600; index++) {
      const later = botRequestMailFixture({ messageId: `msg_later_${index}` })
      const request = botRequestMail(later.blocks, later.from)
      if (request) {
        rememberBotRequestMailReading({ kind: 'local' }, BOT_REQUEST_FIXTURE_CHAT, request, {
          admitted: false
        })
      }
    }
  })
  expect(result.current?.purpose).toBe('question')
})
