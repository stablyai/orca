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

it("lists the chats kept here, not the host's", async () => {
  const chats = [chat('kept', 'local'), chat('on-host', 'runtime:wsl-ubuntu')]
  await expect(withLocalWslMovedChatIds([MOVED], async () => chats)).resolves.toEqual([
    { ...MOVED, localChatIds: ['kept'] }
  ])
})

it('still lists the project when the saved chats cannot be read', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const unreadable = vi.fn().mockRejectedValue(new Error('locked'))
  await expect(withLocalWslMovedChatIds([MOVED], unreadable)).resolves.toEqual([MOVED])
})

it('keeps ordered duplicates only on the first matching repo without changing saved rows', async () => {
  const first = Object.freeze({ ...MOVED, localChatIds: Object.freeze(['old']) })
  const folder = { ...MOVED, kind: 'folder' as const }
  const rows = [
    'worktree:repo-1::C:/repo',
    'folder:repo-1',
    'repo-1::/home/dev',
    'other::C:/repo',
    'bad'
  ].map((workspaceId) => ({
    sessionId: workspaceId,
    location: { executionHostId: 'local' as const, workspaceId }
  }))
  const kept = chat('repeat', 'local')
  const saved = Object.freeze([kept, ...rows, kept])
  const result = await withLocalWslMovedChatIds([folder, first, MOVED], async () => saved)
  expect(result).toEqual([
    folder,
    { ...first, localChatIds: ['repeat', 'worktree:repo-1::C:/repo', 'repeat'] },
    MOVED
  ])
})
