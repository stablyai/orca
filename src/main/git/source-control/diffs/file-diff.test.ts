import { chmod, mkdir, mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getBlame } from '../blame/git-blame-read'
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

// Windows has no unreadable mode bits, and root ignores them.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'fails on an unreadable file instead of showing it as deleted',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    await mkdir(join(dir, 'folder'))
    await writeFile(join(dir, 'folder', 'gone.txt'), 'old\n')
    await writeFile(join(dir, 'locked.txt'), 'old\n')
    await git(['add', '.'])
    await commitFixture(git)
    await writeFile(join(dir, 'locked.txt'), 'new\n')
    await chmod(join(dir, 'locked.txt'), 0)
    await rm(join(dir, 'folder'), { recursive: true })
    await writeFile(join(dir, 'folder'), 'now a file')

    await expect(getDiff(dir, 'locked.txt', false)).rejects.toThrow('Could not read locked.txt')
    // Changes mode draws the editor's text beside this HEAD side.
    expect(await getDiff(dir, 'locked.txt', false, true)).toMatchObject({
      originalContent: 'old\n'
    })
    expect(await getDiff(dir, 'folder/gone.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'old\n',
      modifiedContent: ''
    })
  }
)

it('keeps unchanged lines available for revert after a staged rename in Changes mode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await writeFile(join(dir, 'colour.ts'), 'title\none\nkeep this line\ntwo\n')
  await git(['add', '.'])
  await commitFixture(git)
  await git(['mv', 'colour.ts', 'color.ts'])
  await writeFile(join(dir, 'color.ts'), 'title\nONE\nkeep this line\ntwo\n')
  await git(['add', 'color.ts'])
  await writeFile(join(dir, 'color.ts'), 'title\nONE\nkeep this line\nTWO\n')

  expect(await getDiff(dir, 'color.ts', false, true)).toMatchObject({
    originalContent: 'title\none\nkeep this line\ntwo\n',
    modifiedContent: 'title\nONE\nkeep this line\nTWO\n'
  })
})

it('keeps the staged edit out of an unstaged rename revert and in Changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  const old = join(dir, 'colour.ts')
  await writeFile(old, 'one\nkeep this line intact\ntwo\n')
  await git(['add', 'colour.ts'])
  await commitFixture(git)
  await writeFile(old, 'ONE\nkeep this line intact\ntwo\n')
  await git(['add', 'colour.ts'])
  await rename(old, join(dir, 'color.ts'))
  await writeFile(join(dir, 'color.ts'), 'ONE\nkeep this line intact\nTWO\n')
  await git(['add', '-N', 'color.ts'])

  expect(await getDiff(dir, 'color.ts', false)).toMatchObject({
    originalContent: 'ONE\nkeep this line intact\ntwo\n',
    modifiedContent: 'ONE\nkeep this line intact\nTWO\n'
  })
  expect(await getDiff(dir, 'color.ts', false, true)).toMatchObject({
    originalContent: 'one\nkeep this line intact\ntwo\n',
    modifiedContent: 'ONE\nkeep this line intact\nTWO\n'
  })
})

it('finds the committed file under the letter case Git tracks when the host ignores case', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await git(['config', 'core.ignorecase', 'on'])
  await mkdir(join(dir, 'components'))
  await writeFile(join(dir, 'components', 'Card.tsx'), 'old\n')
  await git(['add', '.'])
  await commitFixture(git)
  await rename(join(dir, 'components'), join(dir, 'Components'))
  await writeFile(join(dir, 'Components', 'Card.tsx'), 'new\n')

  expect(await getDiff(dir, 'Components/Card.tsx', false, true)).toMatchObject({
    originalContent: 'old\n',
    modifiedContent: 'new\n'
  })
  expect(await getBlame(dir, 'Components/Card.tsx')).toMatchObject({
    kind: 'ready',
    headText: 'old\n',
    commits: [{ author: 'Diff Fixture' }]
  })

  // Where case matters these are two files, and this one is new.
  await git(['config', 'core.ignorecase', 'false'])
  expect(await getDiff(dir, 'Components/Card.tsx', false, true)).toMatchObject({
    originalContent: '',
    modifiedContent: 'new\n'
  })
})

it('reads the staged sides under the letter case Git tracks when the host ignores case', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await git(['config', 'core.ignorecase', 'true'])
  await mkdir(join(dir, 'components'))
  await writeFile(join(dir, 'components', 'Card.tsx'), 'old\n')
  await git(['add', '.'])
  await commitFixture(git)
  await writeFile(join(dir, 'components', 'Card.tsx'), 'staged\n')
  await git(['add', 'components/Card.tsx'])
  await rename(join(dir, 'components'), join(dir, 'Components'))
  await writeFile(join(dir, 'Components', 'Card.tsx'), 'new\n')

  expect(await getDiff(dir, 'Components/Card.tsx', true)).toMatchObject({
    originalContent: 'old\n',
    modifiedContent: 'staged\n'
  })

  // A case-only rename with a rewrite is a delete plus an add; the deleted row must not borrow the new file.
  await git(['rm', '-qf', '--cached', 'components/Card.tsx'])
  await git(['add', 'Components/Card.tsx'])
  expect(await getDiff(dir, 'components/Card.tsx', true)).toMatchObject({
    originalContent: 'old\n',
    modifiedContent: ''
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

  expect(await getDiff(dir, 'image.png', false)).toMatchObject({
    originalContent: '',
    originalIsBinary: false
  })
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
  expect(await getDiff(dir, 'image.png', false)).toMatchObject({
    originalContent: '',
    originalIsBinary: false
  })
})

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
