import { expect, it } from 'vitest'
import { CsvByteIndex } from './csv-byte-index'

it('keeps UTF-16 page ranges aligned across split code units and quoted line breaks', () => {
  // Why: large UTF-16 exports were rejected as binary because the scan read their zero bytes as NUL.
  const bytes = Buffer.from(`\uFEFFa,b\r\n"x\r\ny",🙂\r\n${'a,b\r\n'.repeat(254)}끝,z\r`, 'utf16le')
  bytes.swap16()
  const index = new CsvByteIndex(44)
  let start = 0
  for (const end of [1, 3, 19, 2572, 2573, 2581, 2582]) {
    index.feed(bytes.subarray(start, end))
    start = end
  }

  expect(index.finish()).toMatchObject({
    rowCount: 257,
    columnCount: 2,
    pages: [
      { start: 0, end: 2574, firstRow: 0, rowCount: 256 },
      { start: 2574, end: 2582, firstRow: 256, rowCount: 1 }
    ]
  })
})
