import { expect, it, vi } from 'vitest'
import { WorktreeSet } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { WORKTREE_SET_METHOD } from './worktree-set-method'

async function setDisplayName(displayName: string): Promise<unknown> {
  const updateManagedWorktreeMeta = vi
    .fn<(selector: string, updates: unknown) => Promise<{ id: string }>>()
    .mockResolvedValue({ id: 'repo-1::/w' })
  const runtime = { updateManagedWorktreeMeta }
  await WORKTREE_SET_METHOD.handler(
    WorktreeSet.parse({ worktree: 'id:repo-1::/w', displayName }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a display-name-only update reads just this runtime member.
    { runtime } as unknown as Parameters<typeof WORKTREE_SET_METHOD.handler>[1]
  )
  return updateManagedWorktreeMeta.mock.calls[0]?.[1]
}

it('stores a padded display name trimmed and pinned', async () => {
  expect(await setDisplayName('  spaced  ')).toMatchObject({
    displayName: 'spaced',
    displayNameIsPinned: true
  })
})
