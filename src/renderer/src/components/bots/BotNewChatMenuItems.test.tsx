// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { Bot } from '../../../../shared/bot-types'
import { BotNewChatMenuItems } from './BotNewChatMenuItems'

vi.mock('./use-bot-new-chat-launch', () => ({
  useBotNewChatLaunch: () => ({ startSideChat: vi.fn() })
}))

afterEach(cleanup)

const bot: Bot = {
  id: 'release-helper',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-release-helper',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'release-helper-chat',
  createdAt: 0,
  updatedAt: 0
}

it('keeps the bot title and a visible loading label above the placeholder rows while loading', () => {
  render(
    <DropdownMenu open modal={false}>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent>
        <BotNewChatMenuItems
          bot={bot}
          offers={{
            agents: [{ agent: 'claude' }],
            searchAgents: [{ agent: 'claude' }],
            workspaceTabs: 'all'
          }}
          model={{ state: 'loading', placeholderCount: 3 }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const title = screen.getByText('Release helper')
  expect(title.closest('[data-slot="dropdown-menu-label"]')?.textContent).toBe(
    'Release helper· Side chats'
  )
  expect(screen.getByText('Loading agents')).toBeTruthy()
  expect(
    document.querySelectorAll('[data-slot="dropdown-menu-item"][aria-label="Loading agents"]')
  ).toHaveLength(3)
})
