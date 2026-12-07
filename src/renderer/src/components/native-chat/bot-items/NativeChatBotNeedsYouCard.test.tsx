// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

const mocks = vi.hoisted(() => ({
  openBotItem: vi.fn()
}))

const BOT: Bot = {
  id: 'agent-1',
  name: 'Relay',
  hostId: 'local',
  folder: 'relay',
  folderWorkspaceId: 'fw-relay',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-1',
  createdAt: 0,
  updatedAt: 0
}

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForWorkspace: () => BOT
}))
vi.mock('@/components/bots/items/bot-item-open', () => ({
  openBotItem: mocks.openBotItem
}))
vi.mock('../media/visuals/native-chat-visual-owner', () => ({
  useNativeChatVisualOwner: () => ({ worktreeId: 'folder:fw-relay' })
}))

afterEach(() => {
  cleanup()
  mocks.openBotItem.mockReset()
})

it('clamps each ask row to one line with ellipsis while keeping the full question in title and Open working', () => {
  const fullQuestion =
    '**Migrate in-flight jobs** to the new 60s ceiling?\nApply immediately or let active retries finish?'
  const { container, getByRole } = render(
    <NativeChatBotNeedsYouCards
      items={[{ uid: 'item-412', questionId: 'q-412', question: fullQuestion }]}
    />
  )
  const row = container.querySelector('[data-bot-needs-you]')!
  expect(row.className).toContain('items-center')
  const question = row.querySelector('p')!
  expect(question.className).toContain('truncate')
  expect(question.className).not.toContain('line-clamp-2')
  expect(question.textContent).toBe('Migrate in-flight jobs to the new 60s ceiling?')
  expect(question.getAttribute('title')).toBe(fullQuestion)
  expect(row.textContent).toContain('Needs you')

  fireEvent.click(getByRole('button', { name: 'Open' }))
  expect(mocks.openBotItem).toHaveBeenCalledWith(BOT, 'item-412')
})
