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

// U+FFFD is a real character an author may write; fatal decoding alone decides corruption.
const AUTHORED_LINE = '// literal \uFFFD stays\n'

function utf16LeBytes(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
}

function utf16BeBytes(text: string): Buffer {
  const le = Buffer.from(text, 'utf16le')
  for (let index = 0; index + 1 < le.length; index += 2) {
    const first = le[index]!
    le[index] = le[index + 1]!
    le[index + 1] = first
  }
  return Buffer.concat([Buffer.from([0xfe, 0xff]), le])
}

it.each([
  ['a UTF-16 LE BOM', utf16LeBytes(AUTHORED_LINE)],
  ['a UTF-16 BE BOM', utf16BeBytes(AUTHORED_LINE)]
])('keeps an authored U+FFFD in %s diff text', async (_name, bytes) => {
  await expect(decodeGitDiffUtf16Text(bytes, undefined, false)).resolves.toBe(AUTHORED_LINE)
})

it('keeps an authored U+FFFD decoded from GB18030, streamed or whole', async () => {
  const sequence = Buffer.from([0x84, 0x31, 0xa4, 0x37])
  const whole = Buffer.concat([Buffer.from('before '), sequence, Buffer.from(' after\n')])
  await expect(
    decodeLegacyGitDiffText(whole, { fileEncoding: 'gb18030', guessFileEncoding: false })
  ).resolves.toBe('before \uFFFD after\n')

  const streamed = Buffer.concat([Buffer.alloc(300_000, 'A'), sequence])
  await expect(
    decodeLegacyGitDiffText(streamed, { fileEncoding: 'gb18030', guessFileEncoding: false })
  ).resolves.toBe(`${'A'.repeat(300_000)}\uFFFD`)
})

it.each([
  ['a lone UTF-16 surrogate', utf16LeBytes('\uFFFD\ud800')],
  ['NUL-bearing UTF-16 text', utf16LeBytes('a\0b')]
])('still refuses %s', async (_name, bytes) => {
  await expect(decodeGitDiffUtf16Text(bytes, undefined, false)).resolves.toBeUndefined()
})

it('still refuses an incomplete GB18030 sequence', async () => {
  await expect(
    decodeLegacyGitDiffText(Buffer.concat([Buffer.from('x'), Buffer.from([0x84, 0x31])]), {
      fileEncoding: 'gb18030',
      guessFileEncoding: false
    })
  ).resolves.toBeUndefined()
})
