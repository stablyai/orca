import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeGitDiffUtf16Text, decodeLegacyGitDiffText } from './git-diff-text-encoding'

const NodeTextDecoder = TextDecoder

function countGb18030Euros(bytes: Uint8Array): number {
  let count = 0
  for (let index = bytes.indexOf(0xa2); index !== -1; index = bytes.indexOf(0xa2, index + 1)) {
    if (bytes[index + 1] === 0xe3) {
      count++
    }
  }
  return count
}

// Electron's ICU, unlike Node's, throws on a lone 0x80 under gbk and gb18030 but reads 0x80 trail bytes.
class ElectronTextDecoder extends NodeTextDecoder {
  decode(...args: Parameters<TextDecoder['decode']>): string {
    const decoded = super.decode(...args)
    const input = args[0]
    const euros = decoded.split('€').length - 1
    if (this.fatal && input instanceof Uint8Array && euros > countGb18030Euros(input)) {
      throw new TypeError(`The encoded data was not valid for encoding ${this.encoding}`)
    }
    return decoded
  }
}

beforeEach(() => {
  vi.stubGlobal('TextDecoder', ElectronTextDecoder)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it.each([
  ['a CP936 euro sign', '2f2f20bcdbb8f1a3ba80313030', '// 价格：€100'],
  ['a 0x80 trail byte followed by a lone euro', '818080', '亐€']
])('decodes %s that Electron rejects as a lone 0x80', async (_name, hex, expected) => {
  await expect(
    decodeLegacyGitDiffText(Buffer.from(hex, 'hex'), {
      fileEncoding: 'gbk',
      guessFileEncoding: false
    })
  ).resolves.toBe(expected)
})

it('keeps a character that straddles a 256 KB decode window intact', async () => {
  const bytes = Buffer.concat([
    Buffer.alloc(256 * 1024 - 1, 'A'),
    Buffer.from('818080', 'hex'),
    Buffer.from('tail text')
  ])

  await expect(
    decodeLegacyGitDiffText(bytes, { fileEncoding: 'gbk', guessFileEncoding: false })
  ).resolves.toBe(new NodeTextDecoder('gbk').decode(bytes))
})

it.each([
  ['ASCII', '680069000d000a00', 'hi\r\n'],
  ['Cyrillic', '3c04380440040a00', 'мир\n'],
  ['a character whose low byte is NUL', '610020000001', 'a Ā']
])('decodes BOM-less UTF-16 %s that is also valid UTF-8', async (_name, hex, expected) => {
  const littleEndian = Buffer.from(hex, 'hex')
  const bigEndian = Buffer.from(littleEndian).swap16()

  await expect(decodeGitDiffUtf16Text(littleEndian, 'utf16le', true)).resolves.toBe(expected)
  await expect(decodeGitDiffUtf16Text(bigEndian, 'utf16be', true)).resolves.toBe(expected)
  await expect(decodeGitDiffUtf16Text(littleEndian, 'utf16be', true)).resolves.toBeUndefined()
  await expect(decodeGitDiffUtf16Text(bigEndian, 'utf16le', true)).resolves.toBeUndefined()
})

it.each([
  ['ASCII with a stray NUL', 'hello world\0'],
  ['single-character columns with a stray NUL', '1\t2\t3\t4\t5\0'],
  ['NUL-separated paths', 'src/a.ts\0src/b.tsx\0'],
  ['UTF-32', 'h\0\0\0i\0\0\0']
])('does not decode %s as UTF-16', async (_name, text) => {
  const bytes = Buffer.from(text)

  await expect(decodeGitDiffUtf16Text(bytes, 'utf16le', true)).resolves.toBeUndefined()
  await expect(decodeGitDiffUtf16Text(bytes, 'utf16be', true)).resolves.toBeUndefined()
})
