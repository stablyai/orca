import { copyFile, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { readOperationInGitDir } from '../../git/source-control/mutations/git-conflict-operation'
import { requireMove, withMoveGit, type MoveGit } from './move-git'

export type MoveState = { head: string; branch: string; index: string; files: string }

export function sameMoveState(a: MoveState, b: MoveState) {
  return a.head === b.head && a.branch === b.branch && a.index === b.index && a.files === b.files
}

async function checkChanges(
  git: MoveGit,
  index: string,
  from: string,
  to: string,
  cached: boolean
) {
  if (from === to) {
    return
  }
  const raw = await git.run([
    'diff-tree',
    '-r',
    '--no-renames',
    '--no-commit-id',
    '--raw',
    '-z',
    from,
    to
  ])
  const fields = raw.split('\0')
  const paths: string[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    requireMove(!/^:(?:160000 |[0-7]{6} 160000 )/.test(fields[i]), 'submodule')
    paths.push(fields[i + 1])
  }
  if (!paths.length) {
    return
  }
  const attrs = await git.run(
    ['check-attr', ...(cached ? ['--cached'] : []), '-z', '--stdin', 'filter'],
    { index, stdin: `${paths.join('\0')}\0` }
  )
  const values = attrs.split('\0')
  for (let i = 2; i < values.length; i += 3) {
    requireMove(['unspecified', 'unset'].includes(values[i]), 'filter')
  }
}

export async function snapshot(git: MoveGit) {
  const dir = await git.run(['rev-parse', '--absolute-git-dir'])
  requireMove((await git.run(['rev-parse', '--show-prefix'])) === '')
  const operation = await readOperationInGitDir(dir, 'throw')
  requireMove(!operation, operation === 'rebase' ? 'rebase' : 'merge')
  const branch = await git.run(['symbolic-ref', 'HEAD'])
  requireMove(branch.startsWith('refs/heads/'))
  const head = await git.run(['rev-parse', 'HEAD'])
  const source = join(dir, 'index')
  const index = join(git.root, 'index')
  const before = await stat(source)
  await copyFile(source, index)
  const entries = await git.run(['ls-files', '-v', '--stage', '-z'], { index })
  requireMove(!/(?:^|\0)[a-zS] /.test(entries))
  if (/(?:^|\0)H 160000 /.test(entries)) {
    const changes = await git.run(
      [
        'status',
        '--porcelain=v2',
        '-z',
        '--ignore-submodules=none',
        '--untracked-files=normal',
        '--no-renames'
      ],
      { index }
    )
    requireMove(!/(?:^|\0)1 .. S/.test(changes), 'submodule')
  }
  const staged = await git.run(['write-tree'], { index })
  await checkChanges(git, index, head, staged, true)
  // Keep Git's racy-clean check even when copyFile or write-tree advanced the timestamp.
  await utimes(index, before.atime, Math.floor(before.mtimeMs / 1000))
  await git.run(['add', '-A'], { index })
  const files = await git.run(['write-tree'], { index })
  await checkChanges(git, index, staged, files, false)
  const after = await stat(source)
  requireMove(
    before.ino === after.ino &&
      before.mtimeMs === after.mtimeMs &&
      head === (await git.run(['rev-parse', 'HEAD'])) &&
      branch === (await git.run(['symbolic-ref', 'HEAD'])),
    'changed'
  )
  return { head, branch: branch.slice('refs/heads/'.length), index: staged, files }
}

export function readMoveState(cwd: string) {
  return withMoveGit(cwd, snapshot)
}
