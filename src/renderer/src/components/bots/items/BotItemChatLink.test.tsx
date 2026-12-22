// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { openBotSession } from '../bot-session-open'
import { BotItemChatLink } from './BotItemChatLink'
import { resolveBotItemChatOpenTarget } from './bot-item-chat-open-target'

vi.mock('./bot-item-chat-open-target', () => ({ resolveBotItemChatOpenTarget: vi.fn() }))
vi.mock('../bot-session-open', () => ({ openBotSession: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const SAVED_CHAT = { sessionId: 'chat-old', isHome: false, gone: false } as const

it('opens the resolved Home Chat when the saved chat is closed', async () => {
  vi.mocked(resolveBotItemChatOpenTarget).mockResolvedValue({
    sessionId: 'chat-home',
    closedHome: true
  })
  render(<BotItemChatLink bot={fixtureCos} chat={SAVED_CHAT} title="Old Home" />)
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(openBotSession).toHaveBeenCalledWith(fixtureCos, 'chat-home'))
  expect(resolveBotItemChatOpenTarget).toHaveBeenCalledWith(fixtureCos, 'chat-old')
  expect(screen.getByTitle('Original chat was closed. Opens Home Chat.')).toBeTruthy()
})

it('opens the saved chat when the host does not answer', async () => {
  vi.mocked(resolveBotItemChatOpenTarget).mockResolvedValue(null)
  render(<BotItemChatLink bot={fixtureCos} chat={SAVED_CHAT} title="Old Home" />)
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(openBotSession).toHaveBeenCalledWith(fixtureCos, 'chat-old'))
  expect(screen.queryByTitle('Original chat was closed. Opens Home Chat.')).toBeNull()
})

it('opens a deleted chat without asking the host', async () => {
  render(
    <BotItemChatLink
      bot={fixtureCos}
      chat={{ sessionId: 'chat-home', isHome: true, gone: true }}
      title="Home Chat"
    />
  )
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(openBotSession).toHaveBeenCalledWith(fixtureCos, 'chat-home'))
  expect(resolveBotItemChatOpenTarget).not.toHaveBeenCalled()
  expect(screen.getByTitle('Original chat was deleted. Opens Home Chat.')).toBeTruthy()
})
