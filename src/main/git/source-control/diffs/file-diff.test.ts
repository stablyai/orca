import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getDiff } from './file-diff'

let repo: string | undefined

afterEach(async () => {
  if (repo) {
    await removeTree(repo)
  }
})

it('shows a file untracked by git rm --cached as added in the unstaged diff', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await writeFile(join(dir, 'f.txt'), 'line one\n')
  await git(['add', '--', 'f.txt'])
  await git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base'
  ])
  await git(['rm', '-q', '--cached', 'f.txt'])

  expect(await getDiff(dir, 'f.txt', false)).toMatchObject({
    kind: 'text',
    originalContent: '',
    modifiedContent: 'line one\n'
  })
})

it('reads a folder workspace file from the nested repo that holds it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-git-nested-diff-'))
  repo = folder
  const member = join(folder, 'member')
  await mkdir(member)
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: member })
  await git(['init', '-q'])
  await writeFile(join(member, 'a.txt'), 'one\n')
  await git(['add', '--', 'a.txt'])
  await git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base'
  ])
  await writeFile(join(member, 'a.txt'), 'one\ntwo\n')

  expect(await getDiff(folder, 'member/a.txt', false)).toMatchObject({
    kind: 'text',
    originalContent: 'one\n',
    modifiedContent: 'one\ntwo\n'
  })
  await git(['add', '--', 'a.txt'])
  expect(await getDiff(folder, 'member/a.txt', true)).toMatchObject({
    kind: 'text',
    originalContent: 'one\n',
    modifiedContent: 'one\ntwo\n'
  })
  await git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'edit'
  ])
  await git(['mv', 'a.txt', 'b.txt'])
  await writeFile(join(member, 'b.txt'), 'one\nthree\n')
  await git(['add', '-A'])
  expect(
    await getDiff(folder, 'member/b.txt', true, false, { oldPath: 'member/a.txt' })
  ).toMatchObject({
    kind: 'text',
    originalContent: 'one\ntwo\n',
    modifiedContent: 'one\nthree\n'
  })
})

it('reads a nested repo file under a directory whose name starts with two dots', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-git-nested-diff-'))
  repo = folder
  const member = join(folder, 'member')
  const dotted = join(member, '..hidden')
  await mkdir(dotted, { recursive: true })
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: member })
  await git(['init', '-q'])
  await writeFile(join(dotted, 'a.txt'), 'one\n')
  await git(['add', '--', '..hidden/a.txt'])
  await git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base'
  ])
  await writeFile(join(dotted, 'a.txt'), 'one\ntwo\n')

  expect(await getDiff(folder, 'member/..hidden/a.txt', false)).toMatchObject({
    kind: 'text',
    originalContent: 'one\n',
    modifiedContent: 'one\ntwo\n'
  })
})

it('reads the old side of a staged rename after its old directory is gone', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-git-nested-diff-'))
  repo = folder
  const member = join(folder, 'member')
  await mkdir(join(member, 'src'), { recursive: true })
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: member })
  await git(['init', '-q'])
  await writeFile(join(member, 'src', 'a.txt'), 'one\n')
  await git(['add', '--', 'src/a.txt'])
  await git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base'
  ])
  await git(['mv', 'src', 'lib'])
  await writeFile(join(member, 'lib', 'a.txt'), 'one\ntwo\n')
  await git(['add', '-A'])

  expect(
    await getDiff(folder, 'member/lib/a.txt', true, false, { oldPath: 'member/src/a.txt' })
  ).toMatchObject({
    kind: 'text',
    originalContent: 'one\n',
    modifiedContent: 'one\ntwo\n'
  })
})
