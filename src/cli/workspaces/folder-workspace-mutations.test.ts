import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { WORKTREE_HANDLERS } from './worktree'
import { printHookWarning } from './worktree-removal-warnings'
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

it('prints CLI warnings for archiveHookSkipped when warning text is omitted', () => {
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (const reason of ['skipped', 'not-attempted', 'checkout-missing'] as const) {
      printHookWarning({ archiveHookSkipped: { reason } }, false)
    }
    printHookWarning(
      { warning: 'already warned', archiveHookSkipped: { reason: 'skipped' } },
      false
    )
    printHookWarning({ archiveHookSkipped: { reason: 'skipped' } }, true)
    expect(errSpy.mock.calls.map(([msg]) => msg)).toEqual([
      "warning: archive script didn't run; pass --run-hooks to run it, or run it manually from the repository.",
      "warning: archive script didn't run because the unregistered worktree checkout was deleted directly; run the archive script manually from the repository if cleanup is still needed.",
      "warning: archive script didn't run because the worktree checkout was already missing.",
      'warning: already warned'
    ])
  } finally {
    errSpy.mockRestore()
  }
})
