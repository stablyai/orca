import { createHash } from 'node:crypto'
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

it('keeps unchanged lines available for revert after an unstaged intent-to-add rename', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  const original = Array.from({ length: 30 }, (_, i) => `${i + 1}\n`).join('')
  await writeFile(join(dir, 'old.txt'), original)
  await git(['add', 'old.txt'])
  await commitFixture(git)
  await rename(join(dir, 'old.txt'), join(dir, 'new.txt'))
  await git(['add', '-N', 'new.txt'])
  const modified = original.replace('5\n', 'first 5\n').replace('23\n', 'second 23\n')
  await writeFile(join(dir, 'new.txt'), modified)

  expect(await getDiff(dir, 'new.txt', false, true)).toMatchObject({
    originalContent: original,
    modifiedContent: modified
  })
  expect(await getDiff(dir, 'new.txt', false, false)).toMatchObject({
    originalContent: original,
    modifiedContent: modified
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

it('only previews cached LFS PDF bytes when their digest matches the stored pointer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  const original = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (old) >>\nendobj\n%%EOF\n')
  const modified = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (new) >>\nendobj\n%%EOF\n')
  const oid = createHash('sha256').update(original).digest('hex')
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${original.length}\n`
  const path = join(dir, 'report.pdf')
  await writeFile(path, pointer)
  await git(['add', '--', 'report.pdf'])
  await commitFixture(git)
  await writeFile(path, modified)

  const folder = join(dir, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4))
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, oid), modified)
  expect(await getDiff(dir, 'report.pdf', false)).toMatchObject({
    kind: 'binary',
    mimeType: 'application/pdf',
    originalContent: '',
    modifiedContent: modified.toString('base64')
  })
  await writeFile(join(folder, oid), original)
  const full = await getDiff(dir, 'report.pdf', false)
  expect(full).toMatchObject({
    kind: 'binary',
    mimeType: 'application/pdf',
    originalContent: original.toString('base64'),
    modifiedContent: modified.toString('base64')
  })

  const fallback = { ...full, originalContent: '', originalIsBinary: false }
  const maxContentBytes = Buffer.byteLength(JSON.stringify(fallback), 'utf8')
  expect(Buffer.byteLength(JSON.stringify(full), 'utf8')).toBeGreaterThan(maxContentBytes)
  const readFull = () => getDiff(dir, 'report.pdf', false)
  const readLimited = () => getDiff(dir, 'report.pdf', false, false, { maxContentBytes })
  // Local and paired callers can ask for the same file at once with different content limits.
  const [fullFirst, limitedSecond] = await Promise.all([readFull(), readLimited()])
  expect(fullFirst).toEqual(full)
  expect(limitedSecond).toEqual(fallback)
  const [limitedFirst, fullSecond] = await Promise.all([readLimited(), readFull()])
  expect(limitedFirst).toEqual(fallback)
  expect(fullSecond).toEqual(full)
})

it.each([{ budgets: [1024, undefined] }, { budgets: [undefined, 1024] }])(
  'keeps concurrent LFS PDF reads with different size budgets apart: $budgets',
  async ({ budgets }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    const original = Buffer.from(`%PDF-1.4\n${'x'.repeat(4096)}\n%%EOF\n`)
    const oid = createHash('sha256').update(original).digest('hex')
    await writeFile(
      join(dir, 'report.pdf'),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${original.length}\n`
    )
    await git(['add', '--', 'report.pdf'])
    await commitFixture(git)
    await writeFile(join(dir, 'report.pdf'), '%PDF-1.4\n%%EOF\n')
    const folder = join(dir, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4))
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, oid), original)

    const diffs = await Promise.all(
      budgets.map((maxContentBytes) =>
        getDiff(dir, 'report.pdf', false, false, { maxContentBytes })
      )
    )
    expect(diffs).toMatchObject(
      budgets.map((limit) => ({
        kind: 'binary',
        originalContent: limit === undefined ? original.toString('base64') : ''
      }))
    )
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
