import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { checkLocalDiskWritePrecondition } from '../../../filesystem/local-file-io/local-disk-write-precondition'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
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
const utf16Text = '// Ā test\n'
const utf16WithoutBom = Buffer.from(utf16Text, 'utf16le')

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'orca-git-diff-encoding-'))
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: repo })
  await git(['init', '-q'])
  await git(['config', 'core.autocrlf', 'false'])
  await writeFile(join(repo, 'short.c'), shortGbkOriginal)
  await writeFile(join(repo, 'guess.c'), gbk)
  await writeFile(join(repo, 'utf8.c'), utf8Text)
  await writeFile(
    join(repo, 'utf16.c'),
    Buffer.concat([Buffer.from([0xff, 0xfe]), utf16WithoutBom])
  )
  await git(['add', '--', 'short.c', 'guess.c', 'utf8.c', 'utf16.c'])
  await git([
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
    'original'
  ])
  await writeFile(join(repo, 'short.c'), shortGbkModified)
  await writeFile(join(repo, 'guess.c'), gb18030)
  await writeFile(join(repo, 'utf16.c'), utf16WithoutBom)
  await git(['add', '--', 'guess.c'])
})

it('honors a UTF-16 BOM and protects the explicit BOM-less decoding from unconfirmed conversion', async () => {
  const defaultDiff = await getDiff(repo, 'utf16.c', false)
  expect(defaultDiff).toMatchObject({
    originalContent: utf16Text,
    originalIsBinary: false,
    modifiedIsBinary: true
  })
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
})

it('keeps the trailing byte of malformed explicit UTF-16 text visible', async () => {
  const path = join(repo, 'utf16.c')
  const encoding = { fileEncoding: 'utf16be' } as const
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
})

it('guesses staged GBK and GB18030 only when enabled and preserves valid UTF-8', async () => {
  const [off, on] = await Promise.all([
    getDiff(repo, 'guess.c', true),
    getDiff(repo, 'guess.c', true, false, { guessFileEncoding: true })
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
