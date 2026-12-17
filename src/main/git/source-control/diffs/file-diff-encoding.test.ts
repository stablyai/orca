import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { checkLocalDiskWritePrecondition } from '../../../filesystem/local-file-io/local-disk-write-precondition'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getBlame } from '../blame/git-blame-read'
import { getDiff } from './file-diff'

installRealWorkerThreadChildProcesses()

let repo: string
const shortGbkOriginal = Buffer.from('2f2f20b2e2cad4d6d0cec40a', 'hex')
const shortGbkModified = Buffer.from('2f2f20b2e2cad4d6d0cec4d0deb8c40a', 'hex')
const gbk = Buffer.from('2f2f20d6d0bbaac8cbc3f1b9b2bacdb9facab9d3c3bcf2cce5d6d0cec4a1a30a', 'hex')
const gb18030 = Buffer.from(
  '2f2f20d6d0bbaac8cbc3f1b9b2bacdb9facab9d3c3bcf2cce5d6d0cec4a1a39534b2350a',
  'hex'
)
const utf8Text = '// UTF-8 中文 \uFFFD\n'
const utf16Text = '// É Ċ test\n'
const utf16WithoutBom = Buffer.from(utf16Text, 'utf16le')
const shiftJisText =
  '// 日本語の文字コードを判定します。これは変更内容を確認するためのテストです。\n'
const shiftJisBytes = Buffer.from(
  '2f2f2093fa967b8cea82cc95b68e9a8352815b836882f094bb92e882b582dc82b7814282b182ea82cd95cf8d5893e0976582f08a6d944682b782e982bd82df82cc83658358836782c582b781420a',
  'hex'
)
const latin1Text = '// À côté du café, Élise prépare déjà un gâteau à la crème.\n'
const latin1Bytes = Buffer.from(latin1Text, 'latin1')

const git = (args: string[]) => gitExecFileAsync(args, { cwd: repo })
const commit = (message: string) =>
  git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=.git/hooks',
    'commit',
    '-qm',
    message
  ])

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'orca-git-diff-encoding-'))
  await git(['init', '-q'])
  await git(['config', 'core.autocrlf', 'false'])
  await writeFile(join(repo, 'short.c'), shortGbkOriginal)
  await writeFile(join(repo, 'guess.c'), gbk)
  await writeFile(join(repo, 'utf8.c'), utf8Text)
  await writeFile(join(repo, 'shift-jis.c'), shiftJisBytes)
  await writeFile(join(repo, 'latin-1.c'), latin1Bytes)
  await writeFile(
    join(repo, 'utf16.c'),
    Buffer.concat([Buffer.from([0xff, 0xfe]), utf16WithoutBom])
  )
  await git(['add', '--', 'short.c', 'guess.c', 'utf8.c', 'utf16.c', 'shift-jis.c', 'latin-1.c'])
  await commit('original')
  await writeFile(join(repo, 'short.c'), shortGbkModified)
  await writeFile(join(repo, 'guess.c'), gb18030)
  await writeFile(join(repo, 'utf16.c'), utf16WithoutBom)
  await git(['add', '--', 'guess.c'])
})

it('honors a UTF-16 BOM and protects the explicit BOM-less decoding from unconfirmed conversion', async () => {
  const oppositeEncoding = await getDiff(repo, 'utf16.c', false, false, { fileEncoding: 'utf16be' })
  expect(oppositeEncoding).toMatchObject({
    originalContent: utf16Text,
    originalIsBinary: false
  })
  expect(await getBlame(repo, 'utf16.c')).toEqual({ kind: 'unavailable' })
  const selected = await getDiff(repo, 'utf16.c', false, false, { fileEncoding: 'utf16le' })
  expect(selected).toMatchObject({
    kind: 'text',
    originalContent: utf16Text,
    modifiedContent: utf16Text
  })
  if (selected.kind !== 'text' || selected.modifiedUtf8DiskSignature === undefined) {
    throw new Error('Expected a working-tree baseline')
  }
  await expect(
    checkLocalDiskWritePrecondition(
      join(repo, 'utf16.c'),
      {
        expectedSignature: selected.modifiedUtf8DiskSignature,
        allowMissing: false,
        requireLosslessUtf8: true
      },
      '// edited\n'
    )
  ).resolves.toBe('not-utf8')

  // A NUL-bearing buffer may also be valid UTF-8 bytes. An explicit setting must not re-decode it.
  await writeFile(join(repo, 'utf16.c'), Buffer.from('// Ā test\n', 'utf16le'))
  expect(await getDiff(repo, 'utf16.c', false, false, { fileEncoding: 'utf16le' })).toMatchObject({
    originalContent: utf16Text,
    modifiedIsBinary: true
  })
})

it('keeps the trailing byte of malformed explicit UTF-16 text visible', async () => {
  const path = join(repo, 'utf16.c')
  const encoding = { fileEncoding: 'utf16be', guessFileEncoding: false } as const
  await writeFile(path, Buffer.from('4e2d6587', 'hex'))
  expect(await getDiff(repo, 'utf16.c', false, false, encoding)).toMatchObject({
    kind: 'text',
    modifiedContent: '中文'
  })
  await writeFile(path, Buffer.from('4e2d658741', 'hex'))
  expect(await getDiff(repo, 'utf16.c', false, false, encoding)).toMatchObject({
    kind: 'text',
    modifiedContent: 'N-e�A'
  })
})

afterEach(async () => {
  if (repo) {
    await removeTree(repo)
  }
})

it('decodes the short GBK diff explicitly and still requires conversion consent', async () => {
  expect(await getDiff(repo, 'short.c', false)).toMatchObject({
    originalContent: shortGbkOriginal.toString('utf8'),
    modifiedContent: shortGbkModified.toString('utf8')
  })
  const settings = { fileEncoding: 'gbk', guessFileEncoding: true } as const
  const result = await getDiff(repo, 'short.c', false, false, settings)
  expect(result).toMatchObject({
    kind: 'text',
    originalContent: '// 测试中文\n',
    modifiedContent: '// 测试中文修改\n'
  })
  if (result.kind !== 'text' || result.modifiedUtf8DiskSignature === undefined) {
    throw new Error('Expected a working-tree baseline')
  }
  const path = join(repo, 'short.c')
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: result.modifiedUtf8DiskSignature,
        allowMissing: false,
        requireLosslessUtf8: true
      },
      '// edited\n'
    )
  ).resolves.toBe('not-utf8')
  expect(await readFile(path)).toEqual(shortGbkModified)
  if (result.modifiedRawDiskSignature === undefined) {
    throw new Error('Expected a raw working-tree digest')
  }
  const rawDiskSignature = result.modifiedRawDiskSignature
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: result.modifiedUtf8DiskSignature,
        allowMissing: false,
        requireLosslessUtf8: true,
        allowLegacyConversion: true
      },
      '// edited\n'
    )
  ).resolves.toBe('changed')
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: result.modifiedUtf8DiskSignature,
        allowMissing: false,
        requireLosslessUtf8: true,
        allowLegacyConversion: true,
        expectedRawSignature: rawDiskSignature
      },
      '// edited\n'
    )
  ).resolves.toBeNull()
})

it('guesses staged GBK and GB18030 by default and preserves valid UTF-8', async () => {
  const [off, on] = await Promise.all([
    getDiff(repo, 'guess.c', true, false, { guessFileEncoding: false }),
    getDiff(repo, 'guess.c', true)
  ])
  expect(off).toMatchObject({
    kind: 'text',
    originalContent: gbk.toString('utf8'),
    modifiedContent: gb18030.toString('utf8')
  })
  expect(on).toMatchObject({
    kind: 'text',
    originalContent: '// 中华人民共和国使用简体中文。\n',
    modifiedContent: '// 中华人民共和国使用简体中文。𠮷\n'
  })
  const utf8 = await getDiff(repo, 'utf8.c', false, false, {
    fileEncoding: 'gbk',
    guessFileEncoding: true
  })
  expect(utf8).toMatchObject({
    kind: 'text',
    originalContent: utf8Text,
    modifiedContent: utf8Text
  })
})

it('guesses Shift-JIS and Latin-1 and honors an explicit encoding over a confident guess', async () => {
  expect(await getDiff(repo, 'shift-jis.c', false)).toMatchObject({
    originalContent: shiftJisText,
    modifiedContent: shiftJisText
  })
  expect(await getDiff(repo, 'latin-1.c', false)).toMatchObject({
    originalContent: latin1Text,
    modifiedContent: latin1Text
  })
  expect(
    await getDiff(repo, 'shift-jis.c', false, false, { fileEncoding: 'iso88591' })
  ).toMatchObject({
    originalContent: shiftJisBytes.toString('latin1'),
    modifiedContent: shiftJisBytes.toString('latin1')
  })
})

it.skipIf(process.platform === 'win32')(
  'reads the stored blob and textconv driver of a POSIX file name with a backslash',
  async () => {
    await git(['config', 'diff.upper.textconv', 'tr a-z A-Z <'])
    await writeFile(join(repo, '.gitattributes'), 'a* diff=upper\n')
    await writeFile(join(repo, 'a\\b.txt'), 'old line\n')
    await git(['add', '--', '.gitattributes', 'a\\b.txt'])
    await commit('backslash')
    await writeFile(join(repo, 'a\\b.txt'), 'new line\n')
    await git(['add', '--', 'a\\b.txt'])

    expect(await getDiff(repo, 'a\\b.txt', true)).toMatchObject({
      kind: 'text',
      originalContent: 'OLD LINE\n',
      modifiedContent: 'NEW LINE\n'
    })
    expect(await getBlame(repo, 'a\\b.txt')).toMatchObject({
      kind: 'ready',
      headText: 'old line\n'
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'diffs a POSIX file whose backslash name starts with a submodule path as a plain file',
  async () => {
    await writeFile(join(repo, 'sub\\notes.md'), 'old\n')
    await git(['add', '--', 'sub\\notes.md'])
    await commit('notes')
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    await git(['update-index', '--add', '--cacheinfo', `160000,${head},sub`])
    await writeFile(join(repo, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n')
    await git(['add', '--', '.gitmodules'])
    await commit('gitlink')
    await writeFile(join(repo, 'sub\\notes.md'), 'new\n')

    expect(await getDiff(repo, 'sub\\notes.md', false)).toMatchObject({
      kind: 'text',
      originalContent: 'old\n',
      modifiedContent: 'new\n'
    })
  }
)
