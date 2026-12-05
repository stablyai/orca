import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { WORKTREE_HANDLERS } from './worktree'
import { FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

it.each(['', '   '])('refuses a blank --display-name (%j) on a folder workspace', async (value) => {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'call',
    ok: true,
    result: {
      capabilities: [FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY],
      folderWorkspace: { id: 'folder-1', name: 'Pinned' },
      worktree: { id: 'folder-1', path: '/work/release', displayName: 'Pinned' }
    },
    _meta: { runtimeId: 'host' }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await expect(
      WORKTREE_HANDLERS['worktree set']!({
        client,
        cwd: process.cwd(),
        flags: new Map([
          ['worktree', 'folder:folder-1'],
          ['display-name', value]
        ]),
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call.mock.calls.map(([method]) => method)).not.toContain('folderWorkspace.update')
  } finally {
    vi.restoreAllMocks()
  }
})
