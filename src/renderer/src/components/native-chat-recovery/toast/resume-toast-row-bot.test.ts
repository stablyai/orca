import { describe, expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import { resumeRowBot } from './resume-toast-row-bot'

const COPY_EDITOR: Bot = {
  id: 'copy-editor',
  name: 'Copy Editor',
  hostId: 'local',
  folder: 'ux',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: {
    needsPermission: true,
    taskComplete: true,
    couldNotFinish: true
  },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

describe('resumeRowBot', () => {
  it("names a bot's chats from its own host only, and never a terminal worker in its folder", () => {
    const chat = { workspaceId: 'folder:home-1' }
    expect(resumeRowBot([COPY_EDITOR], chat, 'local')?.name).toBe('Copy Editor')
    // The same workspace id on a paired server is that server's chat, not this computer's bot.
    expect(resumeRowBot([COPY_EDITOR], chat, 'runtime:server-1')).toBeNull()
    expect(resumeRowBot([COPY_EDITOR], { ...chat, surface: 'terminal' }, 'local')).toBeNull()
    // An SSH workspace's chat in this machine's report is that machine's, even with a colliding id.
    expect(
      resumeRowBot([COPY_EDITOR], { ...chat, executionHostId: 'ssh:box-1' }, 'local')
    ).toBeNull()
    // A paired server's rows are stamped with its runtime host, which is the host its bots are read from.
    // Stamped with that server's host as its listing would be.
    const onServer = stampBotHost('runtime:server-1', COPY_EDITOR)
    expect(
      resumeRowBot([onServer], { ...chat, executionHostId: 'runtime:server-1' }, 'runtime:server-1')
        ?.name
    ).toBe('Copy Editor')
  })
})
