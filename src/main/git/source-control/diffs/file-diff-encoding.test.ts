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
const eucJpBytes = Buffer.from(
  '2f2f20c6fccbdcb8eca4cecab8bbfaa5b3a1bca5c9a4f2c8bdc4eaa4b7a4dea4b9a1a3a4b3a4eca4cfcad1b9b9c6e2cdc6a4f2b3cec7a7a4b9a4eba4bfa4e1a4cea5c6a5b9a5c8a4c7a4b9a1a30a',
  'hex'
)
const latin1Text = '// À côté du café, Élise prépare déjà un gâteau à la crème.\n'
const latin1Bytes = Buffer.from(latin1Text, 'latin1')
const windows1251CodeText = [
  '// Проверяем входные данные перед вызовом функции',
  'static int count(const int *values, size_t length) {',
  '    int total = 0;',
  '    for (size_t index = 0; index < length; index++) {',
  '        total += values[index] > 0;',
  '    }',
  '    return total;',
  '}',
  '// Возвращает сумму элементов массива',
  'static int sum(const int *values, size_t length) {',
  '    int total = 0;',
  '    for (size_t index = 0; index < length; index++) {',
  '        total += values[index];',
  '    }',
  '    return total;',
  '}',
  ''
].join('\n')
const windows1251CodeBytes = Buffer.from(
  '2f2f20cff0eee2e5f0ffe5ec20e2f5eee4edfbe520e4e0ededfbe520efe5f0e5e420e2fbe7eee2eeec20f4f3edeaf6e8e80a73746174696320696e7420636f756e7428636f6e737420696e74202a76616c7565732c2073697a655f74206c656e67746829207b0a20202020696e7420746f74616c203d20303b0a20202020666f72202873697a655f7420696e646578203d20303b20696e646578203c206c656e6774683b20696e6465782b2b29207b0a2020202020202020746f74616c202b3d2076616c7565735b696e6465785d203e20303b0a202020207d0a2020202072657475726e20746f74616c3b0a7d0a2f2f20c2eee7e2f0e0f9e0e5f220f1f3ececf320fdebe5ece5edf2eee220ece0f1f1e8e2e00a73746174696320696e742073756d28636f6e737420696e74202a76616c7565732c2073697a655f74206c656e67746829207b0a20202020696e7420746f74616c203d20303b0a20202020666f72202873697a655f7420696e646578203d20303b20696e646578203c206c656e6774683b20696e6465782b2b29207b0a2020202020202020746f74616c202b3d2076616c7565735b696e6465785d3b0a202020207d0a2020202072657475726e20746f74616c3b0a7d0a',
  'hex'
)
const cp866BatchText = [
  '@echo off',
  'rem Скрипт резервного копирования базы данных',
  'echo Начинаем резервное копирование...',
  'xcopy /s /y C:\\data D:\\backup',
  'echo Готово. Нажмите любую клавишу.',
  'pause',
  ''
].join('\r\n')
const cp866BatchBytes = Buffer.from(
  '406563686f206f66660d0a72656d2091aae0a8afe220e0a5a7a5e0a2adaea3ae20aaaeafa8e0aea2a0ada8ef20a1a0a7eb20a4a0adadebe50d0a6563686f208da0e7a8ada0a5ac20e0a5a7a5e0a2adaea520aaaeafa8e0aea2a0ada8a52e2e2e0d0a78636f7079202f73202f7920433a5c6461746120443a5c6261636b75700d0a6563686f2083aee2aea2ae2e208da0a6aca8e2a520abeea1e3ee20aaaba0a2a8e8e32e0d0a70617573650d0a',
  'hex'
)
const cp866ShortText = '// Ошибка: файл не найден. Проверьте путь к файлу.\n'
const cp866ShortBytes = Buffer.from(
  '2f2f208ee8a8a1aaa03a20e4a0a9ab20ada520ada0a9a4a5ad2e208fe0aea2a5e0ece2a520afe3e2ec20aa20e4a0a9abe32e0a',
  'hex'
)
const cp866UpperText = '// ОШИБКА: ФАЙЛ НЕ НАЙДЕН. ПРОВЕРЬТЕ ПУТЬ К ФАЙЛУ.\n'
const cp866UpperBytes = Buffer.from(
  '2f2f208e9888818a803a209480898b208d85208d808984858d2e208f908e8285909c9285208f93929c208a209480898b932e0a',
  'hex'
)
const windows1251ModuleText = [
  '// Проверяем входные данные',
  'Процедура Записать(Данные)',
  '    Если Данные = Неопределено Тогда',
  '        Возврат;',
  '    КонецЕсли;',
  'КонецПроцедуры',
  ''
].join('\n')
const windows1251ModuleBytes = Buffer.from(
  '2f2f20cff0eee2e5f0ffe5ec20e2f5eee4edfbe520e4e0ededfbe50acff0eef6e5e4f3f0e020c7e0efe8f1e0f2fc28c4e0ededfbe5290a20202020c5f1ebe820c4e0ededfbe5203d20cde5eeeff0e5e4e5ebe5edee20d2eee3e4e00a2020202020202020c2eee7e2f0e0f23b0a20202020caeeede5f6c5f1ebe83b0acaeeede5f6cff0eef6e5e4f3f0fb0a',
  'hex'
)
const windows1251ExcerptText = '        Возврат;\n    КонецЕсли;\n'
const windows1251ExcerptBytes = Buffer.from(
  '2020202020202020c2eee7e2f0e0f23b0a20202020caeeede5f6c5f1ebe83b0a',
  'hex'
)
const cSumFunction = (name: string): string =>
  `static int ${name}(const int *values, size_t length) {\n    int total = 0;\n    for (size_t index = 0; index < length; index++) {\n        total += values[index];\n    }\n    return total;\n}\n`
const windows1251CheckCommentText = '// Проверяем входные данные\n'
const windows1251CheckCommentBytes = Buffer.from(
  '2f2f20cff0eee2e5f0ffe5ec20e2f5eee4edfbe520e4e0ededfbe50a',
  'hex'
)
const windows1251SumCommentText = '// Возвращает сумму\n'
const windows1251SumCommentBytes = Buffer.from('2f2f20c2eee7e2f0e0f9e0e5f220f1f3ececf30a', 'hex')
const czechText =
  'Všichni lidé rodí se svobodní a sobě rovní co do důstojnosti a práv.\nKaždý má právo na svobodu myšlení, svědomí a náboženství.\n'
const czechIso88592Bytes = Buffer.from(
  '56b96963686e69206c6964e920726f64ed2073652073766f626f646eed206120736f62ec20726f766eed20636f20646f2064f973746f6a6e6f7374692061207072e1762e0a4b61be64fd206de1207072e1766f206e612073766f626f6475206d79b96c656eed2c207376ec646f6ded2061206ee1626fbe656e737476ed2e0a',
  'hex'
)
const czechWindows1250Bytes = Buffer.from(
  '569a6963686e69206c6964e920726f64ed2073652073766f626f646eed206120736f62ec20726f766eed20636f20646f2064f973746f6a6e6f7374692061207072e1762e0a4b619e64fd206de1207072e1766f206e612073766f626f6475206d799a6c656eed2c207376ec646f6ded2061206ee1626f9e656e737476ed2e0a',
  'hex'
)
// chardet's Hebrew model outscores its Thai model on these lines but cannot decode Thai bytes.
const windows874CodeBytes = Buffer.from(
  '2f2f20c3d2a4d20a696e7420746f74616c203d20303b0a666f722028696e742069203d20303b2069203c206e3b20692b2b29207b0a20202020746f74616c202b3d2076616c7565735b695d3b0a7d0a2f2f20a4d7b9a4e8d2bcc5c3c7c1a2cda7cda7a4ecbbc3d0a1cdbae3b9cdd2c3ece0c3c2ec0a72657475726e20746f74616c3b0a2f2f20c2a1e0c5d4a10a',
  'hex'
)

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

it('guesses Cyrillic code pages in source code where chardet prefers Latin or has no model', async () => {
  await writeFile(join(repo, 'count.c'), windows1251CodeBytes)
  await writeFile(join(repo, 'backup.bat'), cp866BatchBytes)
  await writeFile(join(repo, 'short.bat'), cp866ShortBytes)
  await writeFile(join(repo, 'upper.bat'), cp866UpperBytes)
  await git(['add', '--', 'count.c', 'backup.bat', 'short.bat', 'upper.bat'])
  await commit('cyrillic')
  expect(await getDiff(repo, 'count.c', false)).toMatchObject({
    originalContent: windows1251CodeText,
    modifiedContent: windows1251CodeText
  })
  expect(await getDiff(repo, 'backup.bat', false)).toMatchObject({
    originalContent: cp866BatchText,
    modifiedContent: cp866BatchText
  })
  // chardet reads this CP866 line as Windows-1255 (Hebrew) and the upper-case one as ASCII.
  expect(await getDiff(repo, 'short.bat', false)).toMatchObject({
    originalContent: cp866ShortText,
    modifiedContent: cp866ShortText
  })
  expect(await getDiff(repo, 'upper.bat', false)).toMatchObject({
    originalContent: cp866UpperText,
    modifiedContent: cp866UpperText
  })
})

it('falls back from a non-Latin script guess that cannot decode the file', async () => {
  await writeFile(join(repo, 'thai.c'), windows874CodeBytes)
  await git(['add', '--', 'thai.c'])
  await commit('thai')
  const result = await getDiff(repo, 'thai.c', false)
  expect(result.kind).toBe('text')
  expect(result.originalContent).not.toContain('\uFFFD')
  expect(result.modifiedContent).toBe(result.originalContent)
})

it('decodes both sides with one encoding guess when neither side is sure of its own', async () => {
  await writeFile(join(repo, 'module.bsl'), windows1251ModuleBytes)
  await git(['add', '--', 'module.bsl'])
  await commit('cyrillic')
  // Both sides score windows-1251 below 50, and the excerpt alone has too few letters to guess.
  await writeFile(join(repo, 'module.bsl'), windows1251ExcerptBytes)
  expect(await getDiff(repo, 'module.bsl', false)).toMatchObject({
    originalContent: windows1251ModuleText,
    modifiedContent: windows1251ExcerptText
  })
})

it("reads a side with too few Cyrillic words to guess with the other side's script", async () => {
  const original = Buffer.concat([windows1251CheckCommentBytes, Buffer.from(cSumFunction('count'))])
  await writeFile(join(repo, 'count.c'), original)
  await git(['add', '--', 'count.c'])
  await commit('cyrillic')
  // The original alone reads as confident ISO-8859-1; the modified side has enough words for windows-1251.
  await writeFile(
    join(repo, 'count.c'),
    Buffer.concat([original, windows1251SumCommentBytes, Buffer.from(cSumFunction('sum'))])
  )
  const originalText = windows1251CheckCommentText + cSumFunction('count')
  expect(await getDiff(repo, 'count.c', false)).toMatchObject({
    originalContent: originalText,
    modifiedContent: originalText + windows1251SumCommentText + cSumFunction('sum')
  })
})

it('decodes each side of an encoding conversion with its own confident guess', async () => {
  await writeFile(join(repo, 'shift-jis.c'), eucJpBytes)
  expect(await getDiff(repo, 'shift-jis.c', false)).toMatchObject({
    kind: 'text',
    originalContent: shiftJisText,
    modifiedContent: shiftJisText
  })
  await writeFile(join(repo, 'czech.txt'), czechIso88592Bytes)
  await git(['add', '--', 'czech.txt'])
  await commit('czech')
  // Each side's confident Latin guess (ISO-8859-2, windows-1250) is final, not the joined sample's.
  await writeFile(join(repo, 'czech.txt'), czechWindows1250Bytes)
  expect(await getDiff(repo, 'czech.txt', false)).toMatchObject({
    originalContent: czechText,
    modifiedContent: czechText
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
