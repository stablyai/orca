import { mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getDiff } from './file-diff'
import { getBlame } from '../blame/git-blame-read'

let repo: string | undefined

afterEach(async () => {
  if (repo) {
    await removeTree(repo)
  }
})

// Git treats every core.ignorecase spelling (`on`, `yes`, `1`, `TRUE`) as enabled, but the
// tracked-path lookup only recognized the literal string `true`, so a case-only directory
// rename made diffs and blame report the renamed file as untracked/new (#88550).
it('finds the tracked blob after a case-only directory rename with core.ignorecase=on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-ignorecase-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await git(['config', 'core.ignorecase', 'on'])
  await mkdir(join(dir, 'components'))
  await writeFile(join(dir, 'components/Card.tsx'), 'old\n')
  await git(['add', '--', 'components/Card.tsx'])
  await git(['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  await rename(join(dir, 'components'), join(dir, 'Components'))
  await writeFile(join(dir, 'Components/Card.tsx'), 'new\n')

  const diff = await getDiff(dir, 'Components/Card.tsx', false, true)
  expect(diff).toMatchObject({
    kind: 'text',
    originalContent: 'old\n',
    modifiedContent: 'new\n'
  })

  const blame = await getBlame(dir, 'Components/Card.tsx')
  expect(blame.kind === 'ready' && blame.headText).toBe('old\n')
})
