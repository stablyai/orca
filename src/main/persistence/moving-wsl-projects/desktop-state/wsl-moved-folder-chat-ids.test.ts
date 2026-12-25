import { expect, it } from 'vitest'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { withLocalWslMovedChatIds } from './wsl-moved-local-chat-ids'

it("lists a moved folder workspace's chats kept here, apart from a project with the same id", async () => {
  const folder: WslMovedProject = {
    kind: 'folder',
    id: 'notes',
    displayName: 'Notes',
    path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
    distro: 'Ubuntu'
  }
  const repo: WslMovedProject = { ...folder, kind: 'repo' }
  const chat = (sessionId: string, executionHostId: 'local' | 'runtime:wsl-ubuntu') => ({
    sessionId,
    location: { executionHostId, workspaceId: 'folder:notes' }
  })
  await expect(
    withLocalWslMovedChatIds([repo, folder], async () => [
      chat('kept', 'local'),
      chat('on-host', 'runtime:wsl-ubuntu')
    ])
  ).resolves.toEqual([repo, { ...folder, localChatIds: ['kept'] }])
})
