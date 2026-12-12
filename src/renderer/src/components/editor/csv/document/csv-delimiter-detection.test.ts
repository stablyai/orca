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

it('picks tab when a header comma ties the tab count and only tabs form consistent columns', () => {
  const source = 'Amount, USD\tCurrency\r\n1000\tUSD\r\n500\tCAD\r\n'
  const delimiter = detectCsvDelimiter('export.csv', source)

  expect(delimiter).toBe('\t')
  expect(parseCsv(source, delimiter).rows).toEqual([
    ['Amount, USD', 'Currency'],
    ['1000', 'USD'],
    ['500', 'CAD']
  ])
})

it.each([
  ['both delimiters form consistent columns', 'a,b\tc\n1,2\t3\n4,5\t6\n', {}],
  ['neither delimiter forms consistent columns', 'a,b\tc\n1\n2,3,4\n', {}],
  ['each row only ends in a tab', 'name,note\t\nA,x\t\nB,y,z\t\nC,w\t\n', {}],
  ['each row only starts with a tab', '\tname,note\n\tA,x\n\tB,y,z\n', {}],
  [
    'a truncated preview has no complete data row',
    'Amount, USD\tCurrency\n1000\tU',
    { truncated: true }
  ]
])('keeps comma on a comma/tab header tie when %s', (_case, source, options) => {
  expect(detectCsvDelimiter('x.csv', source, options)).toBe(',')
})
