// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotRowChatInfoPopover } from './BotRowChatInfoPopover'

vi.mock('../../chats/BotChatsPanel', () => ({
  BotChatsTab: () => (
    <div data-bot-chat-info-content="">
      <div>Home Chat</div>
      <div>Child chat</div>
    </div>
  )
}))

afterEach(cleanup)

const bot: Bot = {
  id: 'info-bot',
  name: 'Info bot',
  hostId: 'local',
  folder: 'info-bot',
  folderWorkspaceId: 'folder-info-bot',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-info-bot',
  createdAt: 1,
  updatedAt: 1
}

it('opens an accessible chat information popover with Home and child chat content', () => {
  render(<BotRowChatInfoPopover bot={bot} />)
  const trigger = screen.getByRole('button', { name: 'Show chats for Info bot' })
  expect(trigger.getAttribute('data-bot-row-chat-info')).toBe('')

  fireEvent.click(trigger)

  expect(screen.getByRole('heading', { name: 'Info bot chats' })).toBeTruthy()
  expect(screen.getByText('Home Chat')).toBeTruthy()
  expect(screen.getByText('Child chat')).toBeTruthy()
})
