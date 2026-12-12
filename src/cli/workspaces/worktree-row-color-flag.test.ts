import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { WORKTREE_HANDLERS } from './worktree'
import {
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

async function setFolderColor(color: string, capabilities: string[]) {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'call',
    ok: true,
    result: {
      capabilities,
      folderWorkspace: { id: 'folder-1', name: 'Notes' },
      worktree: { id: 'folder-1', path: '/work/notes', displayName: 'Notes' }
    },
    _meta: { runtimeId: 'host' }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = WORKTREE_HANDLERS['worktree set']!({
    client,
    cwd: process.cwd(),
    flags: new Map([
      ['worktree', 'folder:folder-1'],
      ['color', color]
    ]),
    json: true
  })
  return { run, call }
}

it('refuses an unknown --color, and a host that would drop it, before any change', async () => {
  try {
    const unknown = await setFolderColor('blurple', [
      FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
      WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY
    ])
    await expect(unknown.run).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(unknown.call).not.toHaveBeenCalled()

    const olderHost = await setFolderColor('red', [
      FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY
    ])
    await expect(olderHost.run).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(olderHost.call.mock.calls.map(([method]) => method)).not.toContain(
      'folderWorkspace.update'
    )
  } finally {
    vi.restoreAllMocks()
  }
})

it('sends a preset --color to the host as its hex value', async () => {
  try {
    const { run, call } = await setFolderColor('red', [
      FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
      WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY
    ])
    await run
    const update = call.mock.calls.find(([method]) => method === 'folderWorkspace.update')
    expect(update?.[1]).toMatchObject({ updates: { rowColor: '#ef4444' } })
  } finally {
    vi.restoreAllMocks()
  }
})
