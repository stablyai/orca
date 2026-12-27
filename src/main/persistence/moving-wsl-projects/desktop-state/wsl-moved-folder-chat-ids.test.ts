import { expect, it } from 'vitest'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { withLocalWslMovedChatIds } from './wsl-moved-local-chat-ids'

it("lists the chats a moved folder workspace keeps here and any deleted here, not the host's", async () => {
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
    withLocalWslMovedChatIds([repo, folder], async () => ({
      saved: [chat('kept', 'local'), chat('on-host', 'runtime:wsl-ubuntu')],
      deletedIds: ['deleted']
    }))
  ).resolves.toEqual([
    { ...repo, localChatIds: ['deleted'] },
    { ...folder, localChatIds: ['kept'] }
  ])
})
