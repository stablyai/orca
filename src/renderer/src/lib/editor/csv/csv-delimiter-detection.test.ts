import { expect, it } from 'vitest'
import { detectCsvDelimiter } from './csv-delimiter-detection'
import { parseCsv } from './csv-parse'

it('keeps paired mid-cell quotes around punctuation in a single column', () => {
  const source = 'Note "a;b"\nOther "c;d"\nLast "e;f"'
  expect(detectCsvDelimiter('notes.csv', source)).toBe(',')
})

it.each([';', '\t'])('finds %j after a literal inch mark in the first header cell', (separator) => {
  const source = `Screen 15"${separator}Qty\nLaptop${separator}3\nMonitor${separator}8`
  const delimiter = detectCsvDelimiter('inventory.csv', source)
  expect(parseCsv(source, delimiter).rows).toEqual([
    ['Screen 15"', 'Qty'],
    ['Laptop', '3'],
    ['Monitor', '8']
  ])
})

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

it('keeps tabs inside a product column when a quoted note contains a semicolon', () => {
  const source =
    'Order;Product\tSize;Notes\nA103;Tea\t100 g;"Low; reorder"\nA104;Coffee\t500 g;Ready\n'
  const delimiter = detectCsvDelimiter('orders.csv', source)

  expect(parseCsv(source, delimiter).rows).toEqual([
    ['Order', 'Product\tSize', 'Notes'],
    ['A103', 'Tea\t100 g', 'Low; reorder'],
    ['A104', 'Coffee\t500 g', 'Ready']
  ])
})

it('keeps a tab table when a literal closing quote would swallow the rest of the sample', () => {
  const source = 'Script (build; test; lint)\tStatus\nprintf "done;"\tOK\nmake test\tOK\n'
  expect(detectCsvDelimiter('commands.csv', source)).toBe('\t')
})

it('keeps tab columns when only a quote after a tab protects the last semicolon', () => {
  const source =
    'Region;Country;City\tDispatch\nEU;FR;"Paris; center"\tReady\nEU;DE;Berlin\t"Hold; review"\n'
  expect(parseCsv(source, detectCsvDelimiter('routes.csv', source)).rows[2]).toEqual([
    'EU;DE;Berlin',
    'Hold; review'
  ])
})

it('ignores the cut-off last record of a truncated prefix when breaking a header tie', () => {
  const source = `a;b,c\nx;${'y'.repeat(70_000)},z\n1,2\n3,4\n`
  const prefix = source.slice(0, 64 * 1024)

  expect(detectCsvDelimiter('large.csv', prefix, { truncated: true })).toBe(',')
})

it('requires two complete quoted-comma rows to switch a truncated preview to semicolons', () => {
  const first = 'Name, size, color;Notes\nTea;"Hot, cold"\n'
  const second = 'Coffee;"Wet, dry"\n'

  expect(detectCsvDelimiter('large.csv', `${first}Coffee;`, { truncated: true })).toBe(',')
  expect(detectCsvDelimiter('large.csv', `${first}${second}Milk`, { truncated: true })).toBe(';')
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

it.each([
  ['a single invoice row', 'Unit price, EUR;Line total, EUR\n12.50;"25,00"\n', ';'],
  [
    'quoted commas in multiple rows',
    'Name, size, color;Notes\nTea;"Hot, cold"\nCoffee;"Wet, dry"\n',
    ';'
  ],
  ['a single ragged numeric comma row', 'id,range (min;max),notes\n1,2;3', ','],
  [
    'a comma row longer than the sample',
    `id,range (min;max),notes\n1;2\n3,4;5,${'x'.repeat(70_000)}\n`,
    ','
  ],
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
  [
    'a single decimal price with a multiline quoted note',
    'Item, size;Price, EUR;Notes, tags\nTea;1,25;"green\nleaf"\n',
    ';'
  ],
  [
    'decimal prices and a comma in a quoted note on the same row',
    'Item, size;Price, EUR;Notes, tags\nTea;1,25;"green, loose"\nCoffee;2,50;"dark"\n',
    ';'
  ],
  [
    'decimal commas quoted only in the last column',
    'Price, EUR;Net\n1,50;"1,20"\n2,00;"1,60"\n',
    ';'
  ],
  ['a ragged comma table', 'name,coords (lat;lon),notes\nA,1.2;3.4\nB,5;6\nC,7;8\n', ','],
  ['a numeric comma table', 'id,score,range (min;max)\n1,95,10;20\n2,80,5;15\n3,70,1;9\n', ','],
  ['a comma table that beats tab', 'a,b,c\td;e\n1,2,3\t4;5\n6,7,8\t9;0\n', ','],
  ['a tab table with digit semicolons', 'a\tb\tc;d\n1\t2;3\n4\t5;6\n', '\t']
])('weighs a header semicolon minority against %s', (_case, source, expected) => {
  expect(detectCsvDelimiter('data.csv', source)).toBe(expected)
})
