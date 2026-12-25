// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import {
  NativeChatSlackMirrorContext,
  type NativeChatSlackMirror
} from './native-chat-slack-mirror'
import { NativeChatSlackMirrorItem } from './NativeChatSlackMirrorItem'

const { openSlackSetup, openBotConnectorsTab } = vi.hoisted(() => ({
  openSlackSetup: vi.fn(),
  openBotConnectorsTab: vi.fn()
}))
vi.mock('@/components/bots/slack/slack-setup-request', () => ({ openSlackSetup }))
vi.mock('@/components/bots/settings/bot-settings-open', () => ({ openBotConnectorsTab }))

const bot: Bot = {
  id: 'atlas',
  name: 'Atlas',
  hostId: 'local',
  folder: 'atlas',
  folderWorkspaceId: 'fw-atlas',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-atlas',
  createdAt: 1,
  updatedAt: 1
}

const mirror: NativeChatSlackMirror = {
  bot: () => bot,
  botName: 'Atlas',
  sessionId: 's',
  link: {
    source: 'slack',
    externalId: 'T1:C9:1792.9:U5',
    sessionId: 's',
    agent: 'claude',
    paneKey: 'chat:s',
    bot: { kind: 'bot', botId: 'atlas' },
    place: '#eng',
    opener: { role: 'member', name: 'Sam Lee' },
    mirror: true,
    createdAt: 1
  },
  anyPosted: true,
  setOn: async () => true,
  post: async () => true,
  status: async () => ({ channelName: '#eng', customize: false })
}

it('Update in Slack opens Slack setup for the bot and the Slack workspace of its thread', async () => {
  render(
    <TooltipProvider>
      <NativeChatSlackMirrorContext.Provider value={mirror}>
        <NativeChatSlackMirrorItem />
      </NativeChatSlackMirrorContext.Provider>
    </TooltipProvider>
  )
  fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Update in Slack' }))
  expect(openSlackSetup).toHaveBeenCalledWith(bot, 'T1')
  expect(openBotConnectorsTab).not.toHaveBeenCalled()
})
