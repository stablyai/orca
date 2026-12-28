import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { readTranscriptLines, splitTranscriptStreamLines } from './transcript-stream-lines'

describe('bounded transcript records', () => {
  async function collect(chunks: (Buffer | string)[], limit: number) {
    const records: string[] = []
    for await (const record of splitTranscriptStreamLines(Readable.from(chunks), limit)) {
      records.push(record.line)
    }
    return records
  }

  it('counts UTF-8 bytes across split codepoints', async () => {
    const bytes = Buffer.from('😀é')
    const chunks = [bytes.subarray(0, 2), bytes.subarray(2, 5), bytes.subarray(5)]
    expect((await collect(chunks, 6))[0]).toBe('😀é')
    await expect(collect(chunks, 5)).rejects.toThrow('record exceeds 5 byte limit')
    expect((await collect(['\ud83d', '\ude00'], 4))[0]).toBe('😀')
  })

  it('counts an oversized record the caller replaces without buffering it', async () => {
    const standIn = (head: string) => (head.startsWith('{"big"') ? '{}' : undefined)
    const read = async (chunks: string[]) => {
      const records: { line: string; byteLength: number; terminated: boolean }[] = []
      for await (const record of splitTranscriptStreamLines(Readable.from(chunks), 8, standIn)) {
        records.push(record)
      }
      return records
    }
    expect(await read(['{"big":"', 'x'.repeat(20), 'y"}\n{"a":1}\n{"big":"zz'])).toEqual([
      { line: '{}', byteLength: 32, terminated: true },
      { line: '{"a":1}', byteLength: 8, terminated: true },
      { line: '{}', byteLength: 10, terminated: false }
    ])
    await expect(read(['{"a":"', 'x'.repeat(20)])).rejects.toThrow('record exceeds 8 byte limit')
  })
})

it('ends a transcript line only at LF or CRLF, wherever chunks split', async () => {
  const bytes = Buffer.from('{"a":"x\u2028y\u2029z"}\r\n\n"😀"\r\n"tail"')
  for (const size of [1, 2, 3, bytes.length]) {
    const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
      bytes.subarray(index * size, (index + 1) * size)
    )
    const lines: string[] = []
    for await (const line of readTranscriptLines(Readable.from(chunks))) {
      lines.push(line)
    }
    expect(lines).toEqual(['{"a":"x\u2028y\u2029z"}', '', '"😀"', '"tail"'])
  }
})
