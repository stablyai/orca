import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeGitDiffUtf16Text, decodeLegacyGitDiffText } from './git-diff-text-encoding'
import { Windows949Decoder } from './windows-949'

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
  constructor(...args: ConstructorParameters<typeof NodeTextDecoder>) {
    // Bun accepts this label, but Node and Electron can reject it.
    if (args[0] === 'iso-8859-16') {
      throw new RangeError('Unsupported encoding')
    }
    super(...args)
  }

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

it('keeps Windows-949 extension pairs across chunks alongside standard Korean text', () => {
  const decoder = new Windows949Decoder()
  expect(decoder.decode(Buffer.from('8141b0a12dc6', 'hex'), { stream: true })).toBe('갂가-')
  expect(decoder.decode(Buffer.from('52a0fea141a2e6a2e7', 'hex'))).toBe('힣좤좥€®')
})

it('rejects an unassigned Windows-949 pair and a dangling lead at end of stream', () => {
  expect(() => new Windows949Decoder().decode(Buffer.from('c653', 'hex'))).toThrow(TypeError)
  const decoder = new Windows949Decoder()
  decoder.decode(Buffer.from([0x81]), { stream: true })
  expect(() => decoder.decode()).toThrow(TypeError)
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

it.each([
  ['427563757265ba74692c20526f6de26e6961', 'București, România'],
  ['a4a6a8b4b8aadefebcbd', '€ŠšŽžȘȚțŒœ']
])('decodes %s as explicit ISO-8859-16 diff text', async (hex, expected) => {
  await expect(
    decodeLegacyGitDiffText(Buffer.from(hex, 'hex'), {
      fileEncoding: 'iso885916',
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
  ['ASCII with a stray NUL', 'hello world\0'],
  ['single-character columns with a stray NUL', '1\t2\t3\t4\t5\0'],
  ['NUL-separated paths', 'src/a.ts\0src/b.tsx\0'],
  ['UTF-32', 'h\0\0\0i\0\0\0']
])('does not decode %s as UTF-16', async (_name, text) => {
  const bytes = Buffer.from(text)

  await expect(decodeGitDiffUtf16Text(bytes, 'utf16le', true)).resolves.toBeUndefined()
  await expect(decodeGitDiffUtf16Text(bytes, 'utf16be', true)).resolves.toBeUndefined()
})

it.each([
  ['Korean', 'bbe7bfebc0da20c0ccb8a7c0bb20c8aec0cec7d5b4cfb4d9', '사용자 이름을 확인합니다'],
  // Its own sample scores as Central European.
  ['French', '2f2f2056e97269666965206c65206e6f6d20e920e02063f474e9', '// Vérifie le nom é à côté']
])('guesses the encoding of %s text that starts after 8 KB of ASCII', async (_name, hex, text) => {
  const ascii = 'int x;\n'.repeat(1400)

  await expect(
    decodeLegacyGitDiffText(Buffer.concat([Buffer.from(ascii), Buffer.from(hex, 'hex')]), {})
  ).resolves.toBe(ascii + text)
})

it('keeps UTF-8 text with one bad byte as UTF-8 when it starts after 8 KB of ASCII', async () => {
  const bytes = Buffer.concat([
    Buffer.from(`${'int x;\n'.repeat(1400)}// naïve café “quoted” – dash\n`),
    Buffer.from([0xe9, 0x0a])
  ])

  await expect(decodeLegacyGitDiffText(bytes, {})).resolves.toBeUndefined()
})
