import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { getCommitDiff } from '../comparisons/commit-diff'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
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
  delete process.env.GIT_ATTR_SOURCE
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
  'previews a cached LFS image without running the checkout filter',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    // A checkout filter reads the object, and a real smudge could download it.
    await writeFile(join(dir, '.gitattributes'), '*.png filter=slow\n')
    await git(['config', 'filter.slow.clean', 'cat'])
    await git(['config', 'filter.slow.smudge', 'echo ran > smudge.log; cat'])
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000949444154789c6360000000020012f84a800000000049454e44ae426082',
      'hex'
    )
    const oid = createHash('sha256').update(png).digest('hex')
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${png.length}\n`
    await writeFile(join(dir, 'image.png'), pointer)
    await git(['add', '--', 'image.png', '.gitattributes'])
    await commitFixture(git)
    // What a checkout leaves on disk, with the object in the local store.
    await writeFile(join(dir, 'image.png'), png)
    const folder = join(dir, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4))
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, oid), png)

    expect(await getDiff(dir, 'image.png', false)).toMatchObject({
      originalContent: png.toString('base64'),
      originalIsBinary: true
    })
    expect(await readFile(join(dir, 'smudge.log'), 'utf8').catch(() => null)).toBeNull()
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
  'reads a file under a parent the checkout replaced with a symlink as absent',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    await mkdir(join(dir, 'tree'))
    await writeFile(join(dir, 'tree', 'file.txt'), 'in the tree\n')
    await git(['add', '.'])
    await commitFixture(git)
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    await mkdir(join(dir, 'elsewhere'))
    await writeFile(join(dir, 'elsewhere', 'file.txt'), 'somewhere else\n')
    await rm(join(dir, 'tree'), { recursive: true })
    await symlink('elsewhere', join(dir, 'tree'))

    // The checkpoint holds the file under a directory; the link leads to another tree's file.
    expect(
      await getCommitDiff(dir, { commitOid: null, parentOid: head, filePath: 'tree/file.txt' })
    ).toMatchObject({ kind: 'text', originalContent: 'in the tree\n', modifiedContent: '' })
  }
)

it.skipIf(process.platform === 'win32')('shows the stored side as checkout wrote it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  // A filter needs no textconv driver, and its name may spell an attribute value.
  await writeFile(
    join(dir, '.gitattributes'),
    'smudged.txt filter=lower\nnamed.txt filter=set\nkeyword.txt ident\n'
  )
  for (const driver of ['lower', 'set']) {
    await git(['config', `filter.${driver}.clean`, 'tr a-z A-Z'])
    await git(['config', `filter.${driver}.smudge`, 'tr A-Z a-z'])
  }
  await writeFile(join(dir, 'smudged.txt'), 'before\n')
  await writeFile(join(dir, 'named.txt'), 'before\n')
  await writeFile(join(dir, 'keyword.txt'), '$Id$\n')
  await git(['add', '.'])
  await commitFixture(git)
  // A real checkout writes the ident-expanded text to disk; recreate that state.
  await rm(join(dir, 'keyword.txt'))
  await git(['checkout', '--', 'keyword.txt'])

  expect(await getDiff(dir, 'smudged.txt', false)).toMatchObject({
    kind: 'text',
    originalContent: 'before\n',
    modifiedContent: 'before\n'
  })
  expect(await getDiff(dir, 'named.txt', false)).toMatchObject({
    kind: 'text',
    originalContent: 'before\n',
    modifiedContent: 'before\n'
  })
  const keyword = await getDiff(dir, 'keyword.txt', false)
  expect(keyword.originalContent).toBe(await readFile(join(dir, 'keyword.txt'), 'utf8'))
  expect(keyword.originalContent).toContain('$Id: ')
})

it.skipIf(process.platform === 'win32')(
  'shows both textconv sides of a comparison against the working tree',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-git-file-diff-'))
    repo = dir
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
    await git(['init', '-q'])
    await writeFile(join(dir, '.gitattributes'), '*.txt diff=upper\n')
    // Git appends the file's path to a textconv command, which therefore ends in a redirect.
    await git(['config', 'diff.upper.textconv', 'tr a-z A-Z <'])
    // A driver that caches its output must keep that cache whole through the reads below.
    await git(['config', 'diff.upper.cachetextconv', 'true'])
    await writeFile(join(dir, 'conv.txt'), 'abc\n')
    await git(['add', '.'])
    await commitFixture(git)
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    // No trailing newline exercises Git's "\ No newline at end of file" marker.
    await writeFile(join(dir, 'conv.txt'), 'abc\ndef')
    const against = (
      parentOid: string,
      filePath: string,
      options: Parameters<typeof getCommitDiff>[2] = {}
    ) => getCommitDiff(dir, { commitOid: null, parentOid, filePath }, options)

    expect(await against(head, 'conv.txt')).toMatchObject({
      kind: 'text',
      originalContent: 'ABC\n',
      modifiedContent: 'ABC\nDEF'
    })

    // A file removed from the index but still on disk is the live file, never a deletion.
    await git(['rm', '-q', '--cached', 'conv.txt'])
    await writeFile(join(dir, 'conv.txt'), 'abc\n\ndef more\n')
    expect(await against(head, 'conv.txt')).toMatchObject({
      kind: 'text',
      originalContent: 'ABC\n',
      modifiedContent: 'ABC\n\nDEF MORE\n'
    })

    // A symlink in place of the file is its target, as the read-only side reader shows it.
    await rm(join(dir, 'conv.txt'))
    await symlink('new.txt', join(dir, 'conv.txt'))
    expect(await against(head, 'conv.txt')).toMatchObject({
      kind: 'text',
      originalContent: 'abc\n',
      modifiedContent: 'new.txt'
    })
    await rm(join(dir, 'conv.txt'))

    // A file the parent lacks, tracked or not, is converted too.
    await writeFile(join(dir, 'new.txt'), 'hello\n')
    expect(await against(head, 'new.txt')).toMatchObject({
      kind: 'text',
      originalContent: '',
      modifiedContent: 'HELLO\n'
    })

    // A driver's single-byte output takes the diff's encoding, which is what keeps its two sides apart.
    await writeFile(join(dir, '.gitattributes'), '*.txt diff=upper\n*.bin diff=cat\n')
    await git(['config', 'diff.cat.textconv', 'cat'])
    await git(['config', 'diff.cat.cachetextconv', 'true'])
    await writeFile(join(dir, 'cafe.bin'), Buffer.from('caf\xe9\n', 'latin1'))
    await writeFile(join(dir, 'conv.txt'), 'abc\n\ndef more\n')
    await git(['add', '.'])
    await commitFixture(git)
    const spaced = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    await writeFile(join(dir, 'cafe.bin'), Buffer.from('caf\xe8\n', 'latin1'))
    expect(await against(spaced, 'cafe.bin', { fileEncoding: 'windows1252' })).toMatchObject({
      kind: 'text',
      originalContent: 'café\n',
      modifiedContent: 'cafè\n'
    })
    // Each driver's cache must stay readable: a notes ref to objects no store keeps makes this fail.
    for (const driver of ['upper', 'cat']) {
      await expect(git(['notes', `--ref=textconv/${driver}`, 'list'])).resolves.toBeDefined()
    }

    // A checkout filter gives the stored form back as the file's own bytes, so both sides still convert.
    await writeFile(
      join(dir, '.gitattributes'),
      '*.txt diff=upper\n*.bin diff=cat\nfiltered.txt filter=quote\n'
    )
    await git(['config', 'filter.quote.clean', "sed 's/^> //'"])
    await git(['config', 'filter.quote.smudge', "sed 's/^/> /'"])
    await writeFile(join(dir, 'filtered.txt'), '> before\n')
    await git(['add', '--', 'filtered.txt'])
    await commitFixture(git)
    const quoted = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    expect(await against(quoted, 'filtered.txt')).toMatchObject({
      kind: 'text',
      originalContent: '> BEFORE\n',
      modifiedContent: '> BEFORE\n'
    })

    // Attributes held by a tree reach the scratch store through the repository's own objects.
    await git(['rm', '-q', '--cached', '.gitattributes'])
    await rm(join(dir, '.gitattributes'))
    if (await readsAttributesFromTree()) {
      process.env.GIT_ATTR_SOURCE = quoted
      expect(await against(quoted, 'conv.txt')).toMatchObject({
        kind: 'text',
        originalContent: 'ABC\n\nDEF MORE\n',
        modifiedContent: 'ABC\n\nDEF MORE\n'
      })
      delete process.env.GIT_ATTR_SOURCE
    }
    await git(['checkout', 'HEAD', '--', '.gitattributes'])

    // A file gone from disk is an empty side, so its stored side keeps the driver's text.
    await rm(join(dir, 'conv.txt'))
    expect(await against(quoted, 'conv.txt')).toMatchObject({
      kind: 'text',
      originalContent: 'ABC\n\nDEF MORE\n',
      modifiedContent: ''
    })
    await git(['checkout', 'HEAD', '--', 'conv.txt'])

    // `git diff` hands the driver the file as it lies on disk. Where checkout would give the stored
    // form back as other bytes, the file is shown as stored instead of converted.
    await writeFile(
      join(dir, '.gitattributes'),
      '*.txt diff=upper\n*.bin diff=cat\nfiltered.txt filter=quote\nflipped.txt filter=flip\n'
    )
    await git(['config', 'filter.flip.clean', 'sed s/X//'])
    await git(['config', 'filter.flip.smudge', 'sed s/^/S/'])
    await writeFile(join(dir, 'flipped.txt'), 'one\n')
    await git(['add', '.'])
    await commitFixture(git)
    const flipped = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    await writeFile(join(dir, 'flipped.txt'), 'Xtwo\n')
    expect(await against(flipped, 'flipped.txt')).toMatchObject({
      kind: 'text',
      originalContent: 'Sone\n',
      modifiedContent: 'Xtwo\n'
    })

    // A failing driver leaves the stored bytes, as the textconv reader always has.
    await git(['config', 'diff.upper.textconv', 'definitely-missing-command <'])
    const stored = {
      kind: 'text',
      originalContent: 'abc\n\ndef more\n',
      modifiedContent: 'abc\n\ndef more\n'
    }
    expect(await against(spaced, 'conv.txt')).toMatchObject(stored)

    // So does a conversion past the byte cap.
    // Git appends the file's path as the command's last argument; `head` stops at /dev/zero before it.
    const oversized = 'head -c 12582912 /dev/zero'
    expect(
      (
        await gitExecFileAsyncBuffer(
          ['-c', `diff.upper.textconv=${oversized}`, 'cat-file', '--textconv', 'HEAD:conv.txt'],
          { cwd: dir, maxBuffer: 16 * 1024 * 1024 }
        )
      ).stdout.length
    ).toBeGreaterThan(MAX_GIT_SHOW_BYTES)
    await git(['config', 'diff.upper.textconv', oversized])
    expect(await against(spaced, 'conv.txt')).toMatchObject(stored)

    // A store with alternates of its own gets no scratch store, and the read then writes nothing into it.
    await git(['config', 'diff.upper.textconv', 'tr a-z A-Z <'])
    await mkdir(join(dir, 'empty-objects'), { recursive: true })
    await mkdir(join(dir, '.git', 'objects', 'info'), { recursive: true })
    await writeFile(
      join(dir, '.git', 'objects', 'info', 'alternates'),
      `${join(dir, 'empty-objects')}\n`
    )
    await writeFile(join(dir, 'conv.txt'), 'abc\n\ndef more\nadded later\n')
    const looseObjects = async () =>
      (await readdir(join(dir, '.git', 'objects'), { recursive: true })).filter((entry) =>
        /^[0-9a-f]{2}[/\\][0-9a-f]{38,62}$/.test(entry)
      ).length
    const objectsBefore = await looseObjects()
    expect(await against(quoted, 'conv.txt')).toMatchObject({
      kind: 'text',
      originalContent: 'abc\n\ndef more\n',
      modifiedContent: 'abc\n\ndef more\nadded later\n'
    })
    expect(await looseObjects()).toBe(objectsBefore)

    // Every scratch store went with its read.
    expect(
      (await readdir(join(dir, '.git', 'objects'))).filter((name) => name.startsWith('tmp_objdir-'))
    ).toEqual([])
  }
)

it.skipIf(process.platform === 'win32')(
  'refreshes a cached diff once config or attributes enable a conversion',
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

    // Checkout conversion from config alone must also replace a cached raw result.
    const plain = { kind: 'text', originalContent: 'a\nb\n', modifiedContent: 'a\nb\n' }
    await writeFile(join(dir, 't.txt'), 'a\nb\n')
    await git(['add', '--', 't.txt'])
    expect(await getDiff(dir, 't.txt', false)).toMatchObject(plain)
    await git(['config', 'core.autocrlf', 'true'])
    expect(await getDiff(dir, 't.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'a\r\nb\r\n',
      modifiedContent: 'a\nb\n'
    })
    await git(['config', '--unset', 'core.autocrlf'])
    expect(await getDiff(dir, 't.txt', false)).toMatchObject(plain)

    // Attributes a tree holds move while no file changes; no earlier answer may outlive that.
    await writeFile(join(dir, 't.txt'), '$Id$\n')
    await writeFile(join(dir, '.gitattributes'), 't.txt ident\n')
    await git(['add', '--', 't.txt', '.gitattributes'])
    await commitFixture(git)
    const withIdent = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    await git(['branch', 'attr-source', 'HEAD~1'])
    await git(['rm', '-q', '--cached', '.gitattributes'])
    await rm(join(dir, '.gitattributes'))
    if (await readsAttributesFromTree()) {
      process.env.GIT_ATTR_SOURCE = 'attr-source'
      expect(await getDiff(dir, 't.txt', false)).toMatchObject({
        kind: 'text',
        originalContent: '$Id$\n',
        modifiedContent: '$Id$\n'
      })
      await git(['update-ref', 'refs/heads/attr-source', withIdent])
      expect((await getDiff(dir, 't.txt', false)).originalContent).toContain('$Id: ')
      delete process.env.GIT_ATTR_SOURCE
    }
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

/** `GIT_ATTR_SOURCE` arrived in Git 2.41, above the repository's 2.25 baseline; probe in a throwaway repository. */
let treeAttributes: Promise<boolean> | undefined
function readsAttributesFromTree(): Promise<boolean> {
  treeAttributes ??= (async () => {
    const probe = await mkdtemp(join(tmpdir(), 'orca-git-attr-source-'))
    try {
      const git = (args: string[]) => gitExecFileAsync(args, { cwd: probe })
      await git(['init', '-q'])
      await writeFile(join(probe, '.gitattributes'), '*.txt diff=probe\n')
      await git(['add', '.'])
      await git([
        '-c',
        'user.name=p',
        '-c',
        'user.email=p@example.invalid',
        'commit',
        '-q',
        '-m',
        'p'
      ])
      const tree = (await git(['rev-parse', 'HEAD'])).stdout.trim()
      await rm(join(probe, '.gitattributes'))
      const { stdout } = await gitExecFileAsync(['check-attr', 'diff', '--', 'a.txt'], {
        cwd: probe,
        env: { ...process.env, GIT_ATTR_SOURCE: tree }
      })
      return stdout.includes('probe')
    } finally {
      await removeTree(probe)
    }
  })()
  return treeAttributes
}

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
