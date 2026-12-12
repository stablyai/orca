import { expect, it } from 'vitest'
import { detectCsvDelimiter } from './csv-delimiter-detection'
import { parseCsv } from './csv-parse'

it('keeps a comma in a semicolon CSV header when only semicolons form consistent columns', () => {
  const source = 'Amount, local;Currency\n1000;KRW\n500;JPY\n'
  const delimiter = detectCsvDelimiter('currencies.csv', source)

  expect(delimiter).toBe(';')
  expect(parseCsv(source, delimiter).rows).toEqual([
    ['Amount, local', 'Currency'],
    ['1000', 'KRW'],
    ['500', 'JPY']
  ])
})

it('keeps comma when a header tie is followed by consistent comma rows', () => {
  expect(detectCsvDelimiter('x.csv', 'a;b,c\n1,2\n3,4\n')).toBe(',')
})

it('ignores the cut-off last record of a truncated prefix when breaking a header tie', () => {
  const source = `a;b,c\nx;${'y'.repeat(70_000)},z\n1,2\n3,4\n`
  const prefix = source.slice(0, 64 * 1024)

  expect(detectCsvDelimiter('large.csv', prefix, { truncated: true })).toBe(',')
})
