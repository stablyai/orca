import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WORKTREE_SCAN_REPOS_METHOD } from './worktree-scan-repos-method'

it('changes the scan revision when only the root repository name changes', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-scan-'))
  const before = join(parent, 'before')
  const after = join(parent, 'after')
  const scan = (path: string) => {
    const runtime = { showManagedWorktree: async () => ({ path }) }
    return WORKTREE_SCAN_REPOS_METHOD.handler(
      WORKTREE_SCAN_REPOS_METHOD.params.parse({ worktree: 'id:repo-1' }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: 扫描仅读取工作区路径。
      { runtime } as unknown as Parameters<typeof WORKTREE_SCAN_REPOS_METHOD.handler>[1]
    )
  }
  try {
    await mkdir(join(before, '.git'), { recursive: true })
    await writeFile(join(before, '.git', 'HEAD'), 'a'.repeat(40))
    const first = await scan(before)
    expect((await scan(before)).revision).toBe(first.revision)
    await rename(before, after)
    const second = await scan(after)
    expect(second.repos).toEqual([{ ...first.repos[0], name: 'after' }])
    expect(second.revision).not.toBe(first.revision)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
