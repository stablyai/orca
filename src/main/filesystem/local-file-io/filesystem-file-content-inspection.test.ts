import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NOTEBOOK_FILE_BYTES } from '../../../shared/editor/notebooks/notebook-size-limits'
import { MAX_TEXT_FILE_SIZE, readLocalFileContent } from './filesystem-file-content-inspection'

let directory: string | undefined

afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
    directory = undefined
  }
})

async function write(name: string, bytes: Buffer): Promise<string> {
  directory ??= await mkdtemp(join(tmpdir(), 'orca-file-content-'))
  const filePath = join(directory, name)
  await writeFile(filePath, bytes)
  return filePath
}

/** Windows PowerShell 5.1 writes this BOM and encoding for `>` and `Out-File`. */
const utf16le = (text: string): Buffer => Buffer.from(`﻿${text}`, 'utf16le')

const utf16be = (text: string): Buffer => {
  const bytes = utf16le(text)
  bytes.swap16()
  return bytes
}

describe('readLocalFileContent', () => {
  it.each([
    ['UTF-16LE', utf16le],
    ['UTF-16BE', utf16be]
  ])(
    'keeps %s text binary for readers that do not ask for decoded text',
    async (_encoding, encode) => {
      const filePath = await write('requirement.txt', encode('flask==3.1.0\r\n中文\n'))

      await expect(readLocalFileContent(filePath)).resolves.toEqual({
        content: '',
        isBinary: true
      })
    }
  )

  it.each([
    ['UTF-16LE', utf16le],
    ['UTF-16BE', utf16be]
  ])('opens %s text that carries a byte order mark for the editor', async (_encoding, encode) => {
    const filePath = await write('requirement.txt', encode('flask==3.1.0\r\n中文\n'))

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: 'flask==3.1.0\r\n中文\n',
      isBinary: false
    })
  })

  it('opens UTF-16 text larger than the binary probe for the editor', async () => {
    const text = `${'flask==3.1.0\r\n'.repeat(1024)}中文\n`
    const filePath = await write('requirement.txt', utf16le(text))

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: text,
      isBinary: false
    })
    // Every other reader still sees the stored bytes, so it can never write them back as UTF-8.
    await expect(readLocalFileContent(filePath)).resolves.toEqual({
      content: '',
      isBinary: true
    })
  })

  it('opens UTF-16BE text larger than the binary probe for the editor', async () => {
    const text = `${'flask==3.1.0\r\n'.repeat(1024)}中文\n`
    const filePath = await write('requirement.txt', utf16be(text))

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: text,
      isBinary: false
    })
  })

  it('keeps NUL bytes without a byte order mark binary', async () => {
    const filePath = await write('payload.txt', Buffer.from([0x61, 0x00, 0x62]))

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: '',
      isBinary: true
    })
  })

  it('keeps UTF-32 text binary', async () => {
    const filePath = await write('wide.txt', Buffer.from('fffe000041000000', 'hex'))

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: '',
      isBinary: true
    })
  })

  it('keeps UTF-32 text larger than the binary probe binary', async () => {
    const bytes = Buffer.concat([Buffer.from('fffe0000', 'hex'), Buffer.alloc(9000, 0x41)])
    const filePath = await write('wide.txt', bytes)

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: '',
      isBinary: true
    })
  })

  it('reads plain UTF-8 text unchanged', async () => {
    const filePath = await write('notes.txt', Buffer.from('hello\n中文\n'))

    await expect(readLocalFileContent(filePath, { decodeUtf16Bom: true })).resolves.toEqual({
      content: 'hello\n中文\n',
      isBinary: false
    })
  })
})

describe('readLocalFileContent size limits', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-notebook-limit-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('reads a notebook past the text file limit only for a reader that opts in', async () => {
    const text = Buffer.alloc(MAX_TEXT_FILE_SIZE + 1, ' ')
    const notebook = join(dir, 'big.IPYNB')
    const json = join(dir, 'big.json')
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
    const notebook = join(dir, 'huge.ipynb')
    await writeFile(notebook, ' '.repeat(8192))
    await truncate(notebook, MAX_NOTEBOOK_FILE_BYTES + 1)
    await expect(readLocalFileContent(notebook, { notebookLimit: true })).rejects.toThrow(
      /File too large.*128\.0 MB limit/
    )
  })

  it('classifies a large NUL-prefixed binary instead of refusing it at the text limit', async () => {
    const binary = join(dir, 'deck.pptx')
    await writeFile(binary, '')
    await truncate(binary, MAX_TEXT_FILE_SIZE + 1)
    expect((await readLocalFileContent(binary)).isBinary).toBe(true)
  })
})
