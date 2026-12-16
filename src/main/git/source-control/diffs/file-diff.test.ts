import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getCommitDiff } from '../comparisons/commit-diff'
import { getDiff } from './file-diff'
import type * as BlobRead from './git-blob-read'
import { readGitBlobAtIndexPath, readWorkingTreeFile } from './git-blob-read'

vi.mock('./git-blob-read', async (importOriginal) => {
  const actual = await importOriginal<typeof BlobRead>()
  return {
    ...actual,
    readGitBlobAtIndexPath: vi.fn(actual.readGitBlobAtIndexPath),
    readWorkingTreeFile: vi.fn(actual.readWorkingTreeFile)
  }
})

let repo: string | undefined
const realPlatform = process.platform

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  vi.useRealTimers()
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
  await commitFixture(git)
  await git(['rm', '-q', '--cached', 'f.txt'])

  expect(await getDiff(dir, 'f.txt', false)).toMatchObject({
    kind: 'text',
    originalContent: '',
    modifiedContent: 'line one\n'
  })
})

it.skipIf(process.platform === 'win32')(
  'shows a smudged working tree file as unchanged without a textconv driver',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    await writeFile(join(dir, '.gitattributes'), '*.txt filter=lower\n')
    await git(['config', 'filter.lower.clean', 'tr a-z A-Z'])
    await git(['config', 'filter.lower.smudge', 'tr A-Z a-z'])
    // The clean filter stores upper case; checkout smudges it back to what the disk holds.
    await writeFile(join(dir, 'f.txt'), 'before\n')
    await git(['add', '.'])
    await commitFixture(git)

    expect(await getDiff(dir, 'f.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'before\n',
      modifiedContent: 'before\n'
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'reads a symlink as its target text in a read-only comparison only',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    await writeFile(join(dir, 'target.txt'), 'target text\n')
    await symlink('target.txt', join(dir, 'link.txt'))
    await git(['add', '.'])
    await commitFixture(git)
    await rm(join(dir, 'link.txt'))
    await writeFile(join(dir, 'other.txt'), 'other text\n')
    await symlink('other.txt', join(dir, 'link.txt'))
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()

    expect(
      await getCommitDiff(dir, { commitOid: null, parentOid: head, filePath: 'link.txt' })
    ).toMatchObject({
      kind: 'text',
      originalContent: 'target.txt',
      modifiedContent: 'other.txt'
    })
    // The editable unstaged side keeps following the link, as its saves write the referent.
    expect(await getDiff(dir, 'link.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'target.txt',
      modifiedContent: 'other text\n'
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'applies a checkout filter whose name is also a special attribute value',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    // `set` is a literal driver name here, not the attribute's boolean spelling.
    await writeFile(join(dir, '.gitattributes'), '*.txt filter=set\n')
    await git(['config', 'filter.set.clean', 'tr a-z A-Z'])
    await git(['config', 'filter.set.smudge', 'tr A-Z a-z'])
    await writeFile(join(dir, 'f.txt'), 'before\n')
    await git(['add', '.'])
    await commitFixture(git)

    expect(await getDiff(dir, 'f.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'before\n',
      modifiedContent: 'before\n'
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'refreshes a cached binary diff once config or .gitattributes enables a textconv driver',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    await mkdir(join(dir, 'a', 'b'), { recursive: true })
    await writeFile(join(dir, 'a', 'b', 'data.bin'), 'one\0')
    await git(['add', '--', 'a/b/data.bin'])
    await commitFixture(git)
    await writeFile(join(dir, 'a', 'b', 'data.bin'), 'two\0')
    await git(['add', '--', 'a/b/data.bin'])
    // Age every input past the stamp's racy-write margin so the binary result is cached.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
    const textconvDiff = { kind: 'text', originalContent: 'one', modifiedContent: 'two' }

    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject({ kind: 'binary' })
    await writeFile(join(dir, 'a', '.gitattributes'), '*.bin diff=nul\n')
    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject({ kind: 'binary' })
    await git(['config', 'diff.nul.textconv', "tr -d '\\000' <"])
    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject(textconvDiff)

    await writeFile(join(dir, 'a', '.gitattributes'), '')
    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject({ kind: 'binary' })
    await writeFile(join(dir, 'a', '.gitattributes'), '*.bin diff=nul\n')
    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject(textconvDiff)

    await writeFile(join(dir, 'a', '.gitattributes'), '')
    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject({ kind: 'binary' })
    await mkdir(join(dir, '.git', 'info'), { recursive: true })
    await writeFile(join(dir, '.git', 'info', 'attributes'), '*.bin diff=nul\n')
    expect(await getDiff(dir, 'a/b/data.bin', true)).toMatchObject(textconvDiff)
  }
)

it.each([
  ['docs/What is this?.md', 'docs\\What is this\uF03F.md'],
  ['docs/plain.md', 'docs\\plain.md'],
  ['docs\\sub\\What is this?.md', 'docs\\sub\\What is this\uF03F.md'],
  ['docs\\sub\\plain.md', 'docs\\sub\\plain.md']
])('reads %s from a WSL UNC worktree at the name the share lists', async (gitPath, shareTail) => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const worktree = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`
  const onShare = `${worktree}\\${shareTail}`
  vi.mocked(readGitBlobAtIndexPath).mockResolvedValueOnce({
    content: 'old\n',
    isBinary: false,
    exists: true
  })
  vi.mocked(readWorkingTreeFile).mockImplementationOnce(async (filePath) => ({
    content: filePath === onShare ? 'old\nnew\n' : '',
    isBinary: false,
    exists: filePath === onShare
  }))

  expect(await getDiff(worktree, gitPath, false)).toMatchObject({
    kind: 'text',
    originalContent: 'old\n',
    modifiedContent: 'old\nnew\n'
  })
})

async function commitFixture(git: (args: string[]) => Promise<unknown>): Promise<void> {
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
}
