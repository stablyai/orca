import { copyFile, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { readOperationInGitDir } from '../../git/source-control/mutations/git-conflict-operation'
import { MoveGitError, requireMove, withMoveGit, type MoveGit } from './move-git'

/** `intent` lists files added with `git add -N`, which a tree can't hold. */
export type MoveState = {
  head: string
  branch: string
  index: string
  files: string
  intent: string[]
}

const ATTRIBUTE_BATCH_CHARS = 1024 * 1024

export async function readChanges(
  git: MoveGit,
  from: string,
  to: string,
  onChange: (change: { from: string; to: string; path: string }) => void
) {
  let modes: string[] | null = null
  await git.records(
    ['diff-tree', '-r', '--no-renames', '--no-commit-id', '--raw', '-z', from, to],
    (record) => {
      if (modes) {
        onChange({ from: modes[0].slice(1), to: modes[1], path: record })
        modes = null
      } else {
        modes = record.split(' ')
      }
    }
  )
}

async function checkChanges(
  git: MoveGit,
  index: string,
  from: string,
  to: string,
  cached: boolean
) {
  const batches: string[] = []
  await readChanges(git, from, to, (change) => {
    requireMove(change.from !== '160000' && change.to !== '160000', 'submodule')
    const last = batches.length - 1
    if (last < 0 || batches[last].length > ATTRIBUTE_BATCH_CHARS) {
      batches.push(`${change.path}\0`)
    } else {
      batches[last] += `${change.path}\0`
    }
  })
  for (const stdin of batches) {
    const attrs = await git.run(
      ['check-attr', ...(cached ? ['--cached'] : []), '-z', '--stdin', 'filter'],
      { index, stdin }
    )
    const values = attrs.split('\0')
    for (let i = 2; i < values.length; i += 3) {
      requireMove(['unspecified', 'unset'].includes(values[i]), 'filter')
    }
  }
}

async function checkIndexEntries(git: MoveGit, index: string) {
  let hasSubmodule = false
  await git.records(
    ['ls-files', '-v', '--stage', '-z'],
    (record) => {
      requireMove(!/^[a-zS] /.test(record), 'files')
      hasSubmodule ||= record.startsWith('H 160000 ')
    },
    { index }
  )
  if (hasSubmodule) {
    await git.records(
      [
        'status',
        '--porcelain=v2',
        '-z',
        '--ignore-submodules=none',
        '--untracked-files=normal',
        '--no-renames'
      ],
      (record) => requireMove(!/^1 .. S/.test(record), 'submodule'),
      { index }
    )
  }
}

/** Refuses what no pack could take, before anything is read. */
export async function readMoveHead(git: MoveGit) {
  const dir = await git.run(['rev-parse', '--absolute-git-dir'])
  requireMove((await git.run(['rev-parse', '--show-prefix'])) === '')
  const operation = await readOperationInGitDir(dir, 'throw')
  requireMove(!operation, operation === 'rebase' ? 'rebase' : 'merge')
  const branch = await git.run(['rev-parse', '--symbolic-full-name', 'HEAD'])
  requireMove(branch !== 'HEAD', 'detached')
  requireMove(branch.startsWith('refs/heads/'))
  return { dir, branch }
}

/** A trial reads beside a working agent, so files changing meanwhile are no reason to refuse. */
export async function snapshot(git: MoveGit, trial = false): Promise<MoveState> {
  const { dir, branch } = await readMoveHead(git)
  const head = await git.run(['rev-parse', 'HEAD'])
  const source = join(dir, 'index')
  const index = join(git.root, 'index')
  const before = await stat(source)
  await copyFile(source, index)
  await checkIndexEntries(git, index)
  const intent: string[] = []
  await git.records(
    ['diff-files', '--ita-invisible-in-index', '--diff-filter=A', '--name-only', '-z'],
    (path) => {
      // A name Git can't print as UTF-8 arrives as an ordinary new file.
      if (!path.includes('\uFFFD')) {
        intent.push(path)
      }
    },
    { index }
  )
  const staged = await git.run(['write-tree'], { index })
  await checkChanges(git, index, head, staged, true)
  // Keep Git's racy-clean check even when copyFile or write-tree advanced the timestamp.
  await utimes(index, before.atime, Math.floor(before.mtimeMs / 1000))
  await git.run(['add', '-A'], { index }).catch((error) => {
    const known = error instanceof MoveGitError && error.reason !== 'invalid'
    throw known ? error : new MoveGitError('files', { cause: error })
  })
  const files = await git.run(['write-tree'], { index })
  await checkChanges(git, index, staged, files, false)
  const after = await stat(source)
  requireMove(
    trial ||
      (before.ino === after.ino &&
        before.mtimeMs === after.mtimeMs &&
        head === (await git.run(['rev-parse', 'HEAD'])) &&
        branch === (await git.run(['rev-parse', '--symbolic-full-name', 'HEAD']))),
    'changed'
  )
  return { head, branch: branch.slice('refs/heads/'.length), index: staged, files, intent }
}

export function readMoveState(cwd: string) {
  return withMoveGit(cwd, snapshot)
}
