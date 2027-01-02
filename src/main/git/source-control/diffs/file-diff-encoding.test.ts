import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { checkLocalDiskWritePrecondition } from '../../../filesystem/local-file-io/local-disk-write-precondition'
import { readLocalFileContent } from '../../../filesystem/local-file-io/filesystem-file-content-inspection'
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

  // ASCII-only UTF-16 is also valid UTF-8, so only its NULs stop a save from converting it unasked.
  const asciiText = '// ascii\n'
  await writeFile(join(repo, 'utf16.c'), Buffer.from(asciiText, 'utf16le'))
  const ascii = await getDiff(repo, 'utf16.c', false, false, { fileEncoding: 'utf16le' })
  expect(ascii).toMatchObject({ kind: 'text', modifiedContent: asciiText })
  if (ascii.kind !== 'text' || ascii.modifiedUtf8DiskSignature === undefined) {
    throw new Error('Expected a working-tree baseline')
  }
  await expect(
    checkLocalDiskWritePrecondition(
      join(repo, 'utf16.c'),
      {
        expectedSignature: ascii.modifiedUtf8DiskSignature,
        allowMissing: false,
        requireLosslessUtf8: true
      },
      '// edited\n'
    )
  ).resolves.toBe('not-utf8')

  await writeFile(join(repo, 'utf16.c'), '// ASCII with a NUL\0\n')
  expect(await getDiff(repo, 'utf16.c', false, false, { fileEncoding: 'utf16le' })).toMatchObject({
    originalContent: utf16Text,
    modifiedIsBinary: true
  })
})

it('marks a BOM-marked UTF-16 side, whose editor baseline is its text', async () => {
  const path = join(repo, 'utf16.c')
  await writeFile(path, Buffer.from(`\uFEFF${utf16Text}edited\n`, 'utf16le'))
  const diff = await getDiff(repo, 'utf16.c', false, false, {})
  expect(diff).toMatchObject({ modifiedHasUtf16Bom: true })
  expect(await readLocalFileContent(path, { decodeUtf16Bom: true })).toMatchObject({
    content: diff.modifiedContent,
    isBinary: false
  })
  expect((await readLocalFileContent(path)).isBinary).toBe(true)
  expect(await getDiff(repo, 'short.c', false, false, {})).not.toHaveProperty('modifiedHasUtf16Bom')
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

it.each([
  [
    'GBK whose old side has one short comment',
    '2f2f20b6c1c8a1c5e4d6c30a696e7420726561645f636f6e66696728766f6964293b0a2f2f20b1a3b4e6c5e4d6c3b5bdcec4bcfeb2a2b7b5bbd8bde1b9fb0a696e7420736176655f636f6e66696728766f6964293b0a',
    '// 保存配置到文件并返回结果\nint save_config(void);\n',
    '2f2f20b6c1c8a1c5e4d6c30a696e7420726561645f636f6e66696728766f6964293b0a',
    '// 读取配置\nint read_config(void);\n'
  ],
  [
    'GBK whose old side is guessed as Western with a higher score',
    '2f2f20b3f5cabcbbaf0a696e74206d61696e28766f696429207b0a202072657475726e20303b0a7d0a2f2f20cacdb7c5c4dab4e6b2a2cdcbb3f6b3ccd0f20a696e74206d61696e28766f696429207b0a202072657475726e20303b0a7d0a',
    '// 释放内存并退出程序\nint main(void) {\n  return 0;\n}\n',
    '2f2f20b3f5cabcbbaf0a696e74206d61696e28766f696429207b0a202072657475726e20303b0a7d0a',
    '// 初始化\nint main(void) {\n  return 0;\n}\n'
  ],
  [
    'Shift_JIS whose long comment is removed',
    '2f2a208f4997b9202a2f0a766f6964207175697428766f6964293b0a',
    '',
    '2f2a2090dd92e882f095db91b682b582c48381836a8385815b82c996df82e9202a2f0a766f6964207361766528766f6964293b0a2f2a208f4997b9202a2f0a766f6964207175697428766f6964293b0a',
    '/* 終了 */\nvoid quit(void);\n'
  ],
  [
    'windows-1252 French that gains its first curly quotes and euro sign',
    '2f2f2052e973756de92064657320706172616de8747265730a2f2f2093636974e994203520800a',
    '// “cité” 5 €\n',
    '2f2f2052e973756de92064657320706172616de8747265730a',
    '// Résumé des paramètres\n'
  ],
  [
    'French whose only accented letter is guessed as Cyrillic with a higher score',
    '2f2f20e90a2f2f20c02063f474e920647520636166e92c20c96c697365207072e9706172652064e96ae020756e2067e27465617520e0206c61206372e86d650a',
    '// À côté du café, Élise prépare déjà un gâteau à la crème\n',
    '2f2f20e90a',
    '// é\n'
  ]
])(
  'reads both sides of %s in one encoding',
  async (_name, modifiedHex, added, originalHex, kept) => {
    await writeFile(join(repo, 'sides.c'), Buffer.from(originalHex, 'hex'))
    await git(['add', '--', 'sides.c'])
    await commit('sides')
    await writeFile(join(repo, 'sides.c'), Buffer.from(modifiedHex, 'hex'))

    const diff = await getDiff(repo, 'sides.c', false)

    expect(diff.originalContent).toContain(kept)
    expect(diff.modifiedContent).toBe(kept + added)
  }
)

it('keeps UTF-8 with one Latin-1 line readable when the shorter side is guessed as Western', async () => {
  const badLine = Buffer.from('// \xe9t\xe9\n', 'latin1')
  const shorter = '// Résumé\nint main(void) {\n'
  const added = '// Dépôt effectué avec succès\n// à bientôt – déjà là\n'
  await writeFile(join(repo, 'mixed.c'), Buffer.concat([badLine, Buffer.from(shorter)]))
  await git(['add', '--', 'mixed.c'])
  await commit('mixed')
  await writeFile(join(repo, 'mixed.c'), Buffer.concat([badLine, Buffer.from(shorter + added)]))

  const diff = await getDiff(repo, 'mixed.c', false)

  expect(diff.modifiedContent).toContain(shorter + added)
})

it.each([
  [
    'KOI8-R to windows-1251',
    '2f2f20d3d2c5c4c120d7d9d0cfcccec5cec9d120c1c7c5ced4c10a2f2f20fcd4c120d3d4d2c1cec9c3c120d3cfcfc2ddc1c5d40a2f2f20ebcfcdcdc5ced4c9d2cfd7c1d4d82c20cfc2cecfd7ccd1d4d820c920d3cfdac4c1d7c1d4d820dac1c4c1dec9204c696e65617220cfd420d7c1dbc5c7cf20c9cdc5cec90a',
    '// среда выполнения агента\n// Эта страница сообщает\n// Комментировать, обновлять и создавать задачи Linear от вашего имени\n',
    '2f2f20f1f0e5e4e020e2fbefeeebede5ede8ff20e0e3e5edf2e00a2f2f20ddf2e020f1f2f0e0ede8f6e020f1eeeee1f9e0e5f20a2f2f20caeeecece5edf2e8f0eee2e0f2fc2c20eee1edeee2ebfff2fc20e820f1eee7e4e0e2e0f2fc20e7e0e4e0f7e8204c696e65617220eef220e2e0f8e5e3ee20e8ece5ede80a2f2f20e2e5e12deff0eef1eceef2f00a',
    '// веб-просмотр\n'
  ],
  [
    'windows-1250 to ISO-8859-2, which share most letters',
    '2f2f20486173b36f206a657374207a61206b72f3746b69650a2f2f204f649c776965bf206c697374ea207a616461f10a2f2f208c636965bf6b61206a657374206e6965707261776964b36f77610a',
    '// Hasło jest za krótkie\n// Odśwież listę zadań\n// Ścieżka jest nieprawidłowa\n',
    '2f2f20486173b36f206a657374207a61206b72f3746b69650a2f2f204f64b6776965bf206c697374ea207a616461f10a2f2f20a6636965bf6b61206a657374206e6965707261776964b36f77610a2f2f20557375f1207a617a6e61637a6f6e652077696572737a650a',
    '// Usuń zaznaczone wiersze\n'
  ]
])(
  'keeps both sides of a file converted from %s readable',
  async (_name, originalHex, text, modifiedHex, added) => {
    await writeFile(join(repo, 'converted.c'), Buffer.from(originalHex, 'hex'))
    await git(['add', '--', 'converted.c'])
    await commit('converted')
    await writeFile(join(repo, 'converted.c'), Buffer.from(modifiedHex, 'hex'))

    expect(await getDiff(repo, 'converted.c', false)).toMatchObject({
      originalContent: text,
      modifiedContent: text + added
    })
  }
)
