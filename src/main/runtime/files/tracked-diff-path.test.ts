import { mkdir, mkdtemp, realpath, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { ResolvedRuntimeFileWorktree } from './file-target'
import { readTrackedDiffPath } from './tracked-diff-path'

let dir: string

afterEach(async () => {
  await removeTree(dir)
})

it('spells a typed diff path as the index of its own checkout does', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-tracked-diff-path-')))
  const checkout = join(dir, 'app')
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: checkout })
  await mkdir(join(checkout, 'components'), { recursive: true })
  await writeFile(join(checkout, 'components', 'Card.tsx'), 'old\n')
  await git(['init', '-q'])
  await git(['config', 'core.ignorecase', 'true'])
  await git(['add', '.'])
  await rename(join(checkout, 'components'), join(checkout, 'Components'))
  await writeFile(join(checkout, 'Components', 'New.tsx'), 'new\n')

  const readPath = (worktree: Partial<ResolvedRuntimeFileWorktree>, relativePath: string) =>
    readTrackedDiffPath(
      {
        resolveRuntimeGitTarget: async () => ({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only the path and task folder members.
          worktree: worktree as ResolvedRuntimeFileWorktree,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        })
      },
      'id:wt',
      join(checkout, 'Components', 'Card.tsx'),
      relativePath
    )

  expect(await readPath({ path: checkout }, 'Components/Card.tsx')).toBe('components/Card.tsx')
  expect(await readPath({ path: checkout }, 'Components/New.tsx')).toBe('Components/New.tsx')
  expect(
    await readPath(
      {
        path: checkout,
        taskFolderRoot: dir,
        taskFolderMembers: [
          {
            memberId: 'app',
            displayName: 'app',
            kind: 'git',
            sourcePath: checkout,
            checkoutPath: checkout,
            relativePath: 'app'
          }
        ]
      },
      'app/Components/Card.tsx'
    )
  ).toBe('app/components/Card.tsx')

  await git(['config', 'core.ignorecase', 'false'])
  expect(await readPath({ path: checkout }, 'Components/Card.tsx')).toBe('Components/Card.tsx')
})
