import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeLegacyGitDiffTexts } from './git-diff-text-encoding'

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
    decodeLegacyGitDiffTexts([Buffer.from(hex, 'hex'), undefined], {
      fileEncoding: 'gbk',
      guessFileEncoding: false
    })
  ).resolves.toEqual([expected, undefined])
})

it('keeps a character that straddles a 256 KB decode window intact', async () => {
  const bytes = Buffer.concat([
    Buffer.alloc(256 * 1024 - 1, 'A'),
    Buffer.from('818080', 'hex'),
    Buffer.from('tail text')
  ])

  await expect(
    decodeLegacyGitDiffTexts([bytes, undefined], { fileEncoding: 'gbk', guessFileEncoding: false })
  ).resolves.toEqual([new NodeTextDecoder('gbk').decode(bytes), undefined])
})
