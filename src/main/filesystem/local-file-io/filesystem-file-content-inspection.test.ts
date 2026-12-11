import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readLocalFileContent } from './filesystem-file-content-inspection'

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
