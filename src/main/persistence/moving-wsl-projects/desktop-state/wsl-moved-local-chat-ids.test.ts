import { expect, it, vi } from 'vitest'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { withLocalWslMovedChatIds } from './wsl-moved-local-chat-ids'

const PATH = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1'
const MOVED: WslMovedProject = {
  kind: 'repo',
  id: 'repo-1',
  displayName: 'repo-1',
  path: PATH,
  distro: 'Ubuntu'
}
const chat = (sessionId: string, executionHostId: 'local' | 'runtime:wsl-ubuntu') => ({
  sessionId,
  location: { executionHostId, workspaceId: `repo-1::${PATH}` }
})

it("lists the chats kept here and those deleted here, not the host's", async () => {
  const saved = [chat('kept', 'local'), chat('on-host', 'runtime:wsl-ubuntu')]
  await expect(
    withLocalWslMovedChatIds([MOVED], async () => ({ saved, deletedIds: ['deleted'] }))
  ).resolves.toEqual([{ ...MOVED, localChatIds: ['kept', 'deleted'] }])
})

it('lists the chats a moved folder workspace keeps here', async () => {
  const folder: WslMovedProject = { ...MOVED, kind: 'folder', id: 'notes' }
  const location = { executionHostId: 'local' as const, workspaceId: 'folder:notes' }
  await expect(
    withLocalWslMovedChatIds([folder], async () => ({
      saved: [{ sessionId: 'kept', location }],
      deletedIds: []
    }))
  ).resolves.toEqual([{ ...folder, localChatIds: ['kept'] }])
})

it('still lists the project when the saved chats cannot be read', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const unreadable = vi.fn().mockRejectedValue(new Error('locked'))
  await expect(withLocalWslMovedChatIds([MOVED], unreadable)).resolves.toEqual([MOVED])
})
