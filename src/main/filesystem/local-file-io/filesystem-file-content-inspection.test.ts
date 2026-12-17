import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NOTEBOOK_FILE_BYTES } from '../../../shared/editor/notebooks/notebook-size-limits'
import { MAX_TEXT_FILE_SIZE, readLocalFileContent } from './filesystem-file-content-inspection'

describe('readLocalFileContent size limits', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-notebook-limit-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('reads a notebook past the text file limit only for a reader that opts in', async () => {
    const text = Buffer.alloc(MAX_TEXT_FILE_SIZE + 1, ' ')
    const notebook = path.join(dir, 'big.IPYNB')
    const json = path.join(dir, 'big.json')
    await writeFile(notebook, text)
    await writeFile(json, text)
    const opted = { notebookLimit: true }
    expect((await readLocalFileContent(notebook, opted)).content).toHaveLength(text.length)
    // A plain read (every other fs:readFile caller) and any other text file keep 50 MB.
    await expect(readLocalFileContent(notebook)).rejects.toThrow(/File too large.*50\.0 MB limit/)
    await expect(readLocalFileContent(json, opted)).rejects.toThrow(
      /File too large.*50\.0 MB limit/
    )
  })

  it('refuses a notebook past the notebook limit', async () => {
    const notebook = path.join(dir, 'huge.ipynb')
    await writeFile(notebook, ' '.repeat(8192))
    await truncate(notebook, MAX_NOTEBOOK_FILE_BYTES + 1)
    await expect(readLocalFileContent(notebook, { notebookLimit: true })).rejects.toThrow(
      /File too large.*128\.0 MB limit/
    )
  })

  it('classifies a large NUL-prefixed binary instead of refusing it at the text limit', async () => {
    const binary = path.join(dir, 'deck.pptx')
    await writeFile(binary, '')
    await truncate(binary, MAX_TEXT_FILE_SIZE + 1)
    expect((await readLocalFileContent(binary)).isBinary).toBe(true)
  })
})

describe('readLocalFileContent text encodings', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-legacy-encoding-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('decodes GB2312/GBK and GB18030 text and marks it as legacy', async () => {
    const short = path.join(dir, 'short.c')
    const long = path.join(dir, 'long.c')
    const euro = path.join(dir, 'euro.c')
    await writeFile(short, Buffer.from('2f2f20b2e2cad4d6d0cec40a', 'hex'))
    await writeFile(
      long,
      Buffer.from('2f2f20d6d0bbaac8cbc3f1b9b2bacdb9facab9d3c3bcf2cce5d6d0cec4a1a39534b2350a', 'hex')
    )
    await writeFile(euro, Buffer.from('2f2f20bcdbb8f1a3ba80313030', 'hex'))

    expect(await readLocalFileContent(short)).toEqual({
      content: '// 测试中文\n',
      isBinary: false,
      decodedLegacy: true
    })
    expect(await readLocalFileContent(long)).toEqual({
      content: '// 中华人民共和国使用简体中文。𠮷\n',
      isBinary: false,
      decodedLegacy: true
    })
    expect(await readLocalFileContent(euro)).toEqual({
      content: '// 价格：€100',
      isBinary: false,
      decodedLegacy: true
    })
  })

  it('decodes a single GBK character below the detection confidence floor', async () => {
    const file = path.join(dir, 'one.c')
    await writeFile(file, Buffer.from('b2e2', 'hex'))

    expect(await readLocalFileContent(file)).toEqual({
      content: '测',
      isBinary: false,
      decodedLegacy: true
    })
  })

  it('decodes a four-byte-only GB18030 character', async () => {
    const file = path.join(dir, 'four-byte.txt')
    await writeFile(file, Buffer.from('8130d330', 'hex'))

    expect(await readLocalFileContent(file)).toEqual({
      content: 'ђ',
      isBinary: false,
      decodedLegacy: true
    })
  })

  it('finds GBK text after a long ASCII prefix', async () => {
    const file = path.join(dir, 'prefixed.c')
    const prefix = 'a'.repeat(16 * 1024)
    await writeFile(
      file,
      Buffer.concat([Buffer.from(prefix), Buffer.from('2f2f20b2e2cad4d6d0cec40a', 'hex')])
    )

    expect(await readLocalFileContent(file)).toEqual({
      content: `${prefix}// 测试中文\n`,
      isBinary: false,
      decodedLegacy: true
    })
  })

  it('keeps valid UTF-8 text untouched and unmarked', async () => {
    const file = path.join(dir, 'utf8.c')
    const text = '// 测试中文 𠮷\n'
    await writeFile(file, text)

    expect(await readLocalFileContent(file)).toEqual({ content: text, isBinary: false })
  })
})
