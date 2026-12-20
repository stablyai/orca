import { mkdir, mkdtemp, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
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

it('previews a cached LFS image only once the object matches the pointer digest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await git(['config', 'lfs.storage', 'custom-lfs'])
  const oid = '679458e4159b1bfa625a46a9604da805d57da5f6e9f5ca7e4c0aebceaf52a9c4'
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize 69\n`
  await writeFile(join(dir, 'image.png'), pointer)
  await git(['add', '--', 'image.png'])
  await commitFixture(git)
  const modified = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPYIRIBAAKsASUITZvHAAAAAElFTkSuQmCC',
    'base64'
  )
  await writeFile(join(dir, 'image.png'), modified)
  const folder = join(dir, '.git', 'custom-lfs', 'objects', '67', '94')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, oid), modified)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })

  expect((await getDiff(dir, 'image.png', false)).originalContent).toBe(pointer)
  await writeFile(
    join(folder, oid),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgj+oBAAFxAPbk18OvAAAAAElFTkSuQmCC',
      'base64'
    )
  )
  expect(await getDiff(dir, 'image.png', false)).toMatchObject({
    originalContent:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgj+oBAAFxAPbk18OvAAAAAElFTkSuQmCC',
    originalIsBinary: true
  })
  await unlink(join(folder, oid))
  expect((await getDiff(dir, 'image.png', false)).originalContent).toBe(pointer)
})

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

it('reads subdirectory blobs relative to the enclosing repository root', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const sub = join(dir, 'sub')
  const git = (args: string[], cwd = dir) => gitExecFileAsync(args, { cwd })
  await git(['init', '-q'])
  await mkdir(sub, { recursive: true })
  await writeFile(join(dir, 'package.json'), 'root-v1\n')
  await writeFile(join(sub, 'package.json'), 'sub-v1\n')
  await writeFile(join(sub, 'only-in-sub.ts'), 'only-v1\n')
  await writeFile(join(sub, 'old.ts'), 'renamed-v1\n')
  await git(['add', '-A'])
  await commitFixture(git)

  await writeFile(join(sub, 'package.json'), 'sub-v2\n')
  await writeFile(join(sub, 'only-in-sub.ts'), 'only-v2\n')

  expect(await getDiff(sub, 'package.json', false)).toMatchObject({
    kind: 'text',
    originalContent: 'sub-v1\n',
    modifiedContent: 'sub-v2\n'
  })
  expect(await getDiff(sub, 'only-in-sub.ts', false)).toMatchObject({
    kind: 'text',
    originalContent: 'only-v1\n',
    modifiedContent: 'only-v2\n'
  })

  await git(['add', '--', 'package.json'], sub)
  await writeFile(join(sub, 'package.json'), 'sub-v3\n')
  expect(await getDiff(sub, 'package.json', true)).toMatchObject({
    kind: 'text',
    originalContent: 'sub-v1\n',
    modifiedContent: 'sub-v2\n'
  })
  expect(await getDiff(sub, 'package.json', false, true)).toMatchObject({
    kind: 'text',
    originalContent: 'sub-v1\n',
    modifiedContent: 'sub-v3\n'
  })

  await git(['mv', 'old.ts', 'renamed.ts'], sub)
  expect(await getDiff(sub, 'renamed.ts', true, false, { oldPath: 'old.ts' })).toMatchObject({
    kind: 'text',
    originalContent: 'renamed-v1\n',
    modifiedContent: 'renamed-v1\n'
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
