// A side chat started from a split pane's + menu passes that pane's group id to the host
// so the new (or reopened) chat lands in the requesting pane instead of the active/first group.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotNewChatLaunch } from './use-bot-new-chat-launch'

const startWorkspaceAgentSession = vi.hoisted(() => vi.fn(async () => 'session-1'))
const resolveWorkspaceAction = vi.hoisted(() =>
  vi.fn((agent: Bot, workspaceId?: string) => ({
    agent,
    workspaceId: workspaceId ?? 'folder:home',
    isOwnWorkspace: true,
    target: { kind: 'local' as const },
    activationTarget: undefined
  }))
)

vi.mock('../work/workspace-agent-target', () => ({
  resolveWorkspaceAction,
  startWorkspaceAgentSession
}))
vi.mock('./bot-session-open', () => ({
  startAndOpenBotChat: (_agent: unknown, start: () => Promise<string>) => void start()
}))

const BOT: Bot = {
  id: 'bot-1',
  name: 'Helper',
  hostId: 'local',
  folder: 'helper',
  folderWorkspaceId: 'home',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-chat',
  createdAt: 0,
  updatedAt: 0
}

describe('useBotNewChatLaunch', () => {
  beforeEach(() => {
    startWorkspaceAgentSession.mockClear()
    resolveWorkspaceAction.mockClear()
  })

  it.each([
    ['right pane', 'group-right', { agent: 'claude', tabPlacement: { groupId: 'group-right' } }],
    ['left pane', 'group-left', { agent: 'claude', tabPlacement: { groupId: 'group-left' } }],
    ['no split / omitted group', undefined, { agent: 'claude' }]
  ])('passes expected tabPlacement for %s', (_label, groupId, expectedParams) => {
    const { startSideChat } = useBotNewChatLaunch(BOT, 'folder:home', groupId)
    startSideChat('claude')
    expect(startWorkspaceAgentSession).toHaveBeenCalledWith(BOT, expectedParams, 'folder:home')
  })
})
