import { expect, it } from 'vitest'
import { createVibeLegacyLogDecoder } from './vibe-legacy-log-text'

const utf16 = (text: string, bigEndian = false): Buffer => {
  const bytes = Buffer.from(`﻿${text}`, 'utf16le')
  return bigEndian ? bytes.swap16() : bytes
}

function decode(bytes: Buffer, chunkBytes: number): string {
  const decoder = createVibeLegacyLogDecoder()
  let text = ''
  for (let start = 0; start < bytes.length; start += chunkBytes) {
    text += decoder.write(bytes.subarray(start, start + chunkBytes))
  }
  return text + decoder.end()
}

// Outcomes for Vibe 2.26.1's own reader on the same bytes are in the review-6313334466 report.
it('decodes a log exactly, in any chunking, or refuses it', () => {
  const exact: [Buffer, string][] = [
    [Buffer.from('café naïve'), 'café naïve'],
    [Buffer.from('kept � mark'), 'kept � mark'],
    [Buffer.from('﻿café'), 'café'],
    [utf16('café\n𝄞'), 'café\n𝄞'],
    [utf16('café\n𝄞', true), 'café\n𝄞'],
    [Buffer.from('ab'), 'ab'],
    [Buffer.alloc(0), '']
  ]
  const refused: [Buffer, string][] = [
    // cp1252: Vibe guesses a codec here and yields different letters.
    [Buffer.from('café résumé', 'latin1'), 'cannot be decoded without altering it'],
    [Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9, 0x20, 0xff]), 'cannot be decoded'],
    [Buffer.from([0x63, 0x61, 0x66, 0xc3]), 'cannot be decoded'],
    [Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x63, 0x00, 0x00, 0x00]), 'unsupported text encoding'],
    [Buffer.from([0x00, 0x00, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x63]), 'unsupported text encoding']
  ]
  for (const chunkBytes of [1, 3, 1024]) {
    expect(exact.map(([bytes]) => decode(bytes, chunkBytes))).toEqual(exact.map(([, text]) => text))
    for (const [bytes, message] of refused) {
      expect(() => decode(bytes, chunkBytes)).toThrow(message)
    }
  }
})
