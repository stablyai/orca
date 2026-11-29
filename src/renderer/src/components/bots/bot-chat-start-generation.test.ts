import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const toastMocks = vi.hoisted(() => ({
  message: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: Object.assign(toastMocks.message, {
    loading: toastMocks.loading,
    dismiss: toastMocks.dismiss
  })
}))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, options?: { name?: string }) =>
    fallback.replace('{{name}}', options?.name ?? '')
}))

import { beginBotChatStart } from './bot-chat-start-generation'

const NOTICE = { id: 'bot-chat-starting' }
const STILL_STARTING =
  "Still starting Release helper's chat. You can find it in the bot's chats when the host finishes."

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('beginBotChatStart', () => {
  it('shows nothing for a quick start', () => {
    const release = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(499)
    release()
    vi.advanceTimersByTime(30_000)
    expect(toastMocks.loading).not.toHaveBeenCalled()
    expect(toastMocks.message).not.toHaveBeenCalled()
    expect(toastMocks.dismiss).not.toHaveBeenCalled()
  })

  it('says the chat is starting after a moment, as one stable entry, until released', () => {
    const release = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(500)
    expect(toastMocks.loading).toHaveBeenCalledWith('Starting chat…', NOTICE)
    release()
    expect(toastMocks.dismiss).toHaveBeenCalledWith(NOTICE.id)
  })

  it('after 20 s only says the chat is still on its way, with no spinner or failure claim', () => {
    const release = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(500 + 19_999)
    expect(toastMocks.message).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(toastMocks.message).toHaveBeenCalledWith(STILL_STARTING, NOTICE)
    expect(toastMocks.loading).toHaveBeenCalledTimes(1)
    release()
    expect(toastMocks.dismiss).toHaveBeenCalledWith(NOTICE.id)
  })

  it('a release is safe to repeat', () => {
    const release = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(500)
    release()
    release()
    expect(toastMocks.dismiss).toHaveBeenCalledTimes(1)
  })

  it('the latest start owns the notice: an older one settling first leaves it up', () => {
    const older = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(500)
    const newer = beginBotChatStart('Release helper')
    // Already up, so the newer start keeps it without waiting again; still one entry.
    expect(toastMocks.loading).toHaveBeenCalledTimes(2)
    expect(toastMocks.loading).toHaveBeenLastCalledWith('Starting chat…', NOTICE)
    older()
    expect(toastMocks.dismiss).not.toHaveBeenCalled()
    newer()
    expect(toastMocks.dismiss).toHaveBeenCalledTimes(1)
  })

  it('the latest start owns the notice: an older one settling last touches nothing', () => {
    const older = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(500)
    const newer = beginBotChatStart('Release helper')
    newer()
    expect(toastMocks.dismiss).toHaveBeenCalledTimes(1)
    older()
    vi.advanceTimersByTime(30_000)
    expect(toastMocks.dismiss).toHaveBeenCalledTimes(1)
    expect(toastMocks.message).not.toHaveBeenCalled()
  })

  it("a newer start before the older one's notice keeps only the newer start's timing", () => {
    const older = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(300)
    const newer = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(200)
    expect(toastMocks.loading).not.toHaveBeenCalled()
    vi.advanceTimersByTime(300)
    expect(toastMocks.loading).toHaveBeenCalledTimes(1)
    older()
    expect(toastMocks.dismiss).not.toHaveBeenCalled()
    newer()
    expect(toastMocks.dismiss).toHaveBeenCalledTimes(1)
  })

  it("an older start's expiry never replaces the newer start's notice", () => {
    const older = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(500 + 10_000)
    const newer = beginBotChatStart('Release helper')
    vi.advanceTimersByTime(10_000)
    expect(toastMocks.message).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10_000)
    expect(toastMocks.message).toHaveBeenCalledTimes(1)
    older()
    newer()
  })
})
