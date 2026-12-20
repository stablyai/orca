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

it('keeps comma when a header cell holds tabs but only comma rows form consistent columns', () => {
  const source = 'item,price\tUSD\tretail\ntea,1\nmilk,2'
  const delimiter = detectCsvDelimiter('prices.csv', source)

  expect(delimiter).toBe(',')
  expect(parseCsv(source, delimiter).rows).toEqual([
    ['item', 'price\tUSD\tretail'],
    ['tea', '1'],
    ['milk', '2']
  ])
})

it('keeps semicolon when a header cell holds more tabs than the header has semicolons', () => {
  const source = 'a;b\tX\tY\tZ;c\n1;2;3\n4;5;6'
  const delimiter = detectCsvDelimiter('data.csv', source)

  expect(delimiter).toBe(';')
  expect(parseCsv(source, delimiter).rows[0]).toEqual(['a', 'b\tX\tY\tZ', 'c'])
})

it('keeps tab in a .csv when a header cell holds more commas than the header has tabs', () => {
  const source = 'a,b,c,d\tx\ty\n1\t2\t3\n4\t5\t6'
  const delimiter = detectCsvDelimiter('data.csv', source)

  expect(delimiter).toBe('\t')
  expect(parseCsv(source, delimiter).rows[0]).toEqual(['a,b,c,d', 'x', 'y'])
})

it.each([
  [
    'decimal commas under a punctuated header',
    'Product;Price, EUR, incl. VAT\nTea;1,25\nMilk;2,50\n',
    ';'
  ],
  [
    'several decimal-comma columns',
    'Item;Price, EUR, incl. VAT;Qty, kg\nTea;1,25;0,5\nMilk;2;1\n',
    ';'
  ],
  ['a ragged comma table', 'name,coords (lat;lon),notes\nA,1.2;3.4\nB,5;6\nC,7;8\n', ','],
  ['a numeric comma table', 'id,score,range (min;max)\n1,95,10;20\n2,80,5;15\n3,70,1;9\n', ','],
  ['a comma table that beats tab', 'a,b,c\td;e\n1,2,3\t4;5\n6,7,8\t9;0\n', ','],
  ['a tab table with digit semicolons', 'a\tb\tc;d\n1\t2;3\n4\t5;6\n', '\t']
])('weighs a header semicolon minority against %s', (_case, source, expected) => {
  expect(detectCsvDelimiter('data.csv', source)).toBe(expected)
})
