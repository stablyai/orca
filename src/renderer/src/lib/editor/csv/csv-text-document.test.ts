import { describe, expect, it } from 'vitest'
import { parseCsv } from './csv-parse'
import { detectCsvDelimiter } from './csv-delimiter-detection'
import {
  mutateCsvTextDocument,
  parseCsvTextDocument,
  type CsvTableMutation
} from './csv-text-document'

describe('CSV text mutations', () => {
  it('rejects a range fill before repeated large values can exceed the editable file budget', () => {
    const document = parseCsvTextDocument('header\nfirst\nsecond', ',')
    expect(() =>
      mutateCsvTextDocument(document, {
        kind: 'cells',
        edits: [
          { row: 1, column: 0, value: 'x'.repeat(600_000) },
          { row: 2, column: 0, value: 'x'.repeat(600_000) }
        ]
      })
    ).toThrow('Table edits must stay below 1 MiB')
    expect(document.source).toBe('header\nfirst\nsecond')
  })
  it('keeps decimal commas in their cells when an edited header would change the detected delimiter', () => {
    const document = parseCsvTextDocument(
      '\ufeff\r\nItem;Price\r\nTea;1,50\r\nCoffee;2,75\r\n',
      ';'
    )
    const result = mutateCsvTextDocument(document, {
      kind: 'cells',
      edits: [{ row: 1, column: 1, value: 'Price, EUR' }]
    })
    expect(result).toBe('\ufeff\r\nItem;"Price, EUR"\r\nTea;1,50\r\nCoffee;2,75\r\n')
    expect(parseCsv(result, detectCsvDelimiter('orders.csv', result)).rows.slice(1)).toEqual([
      ['Item', 'Price, EUR'],
      ['Tea', '1,50'],
      ['Coffee', '2,75']
    ])
  })
  it.each([
    [0, 'Price, EUR;Item\r\n1,50;Tea\r\n2;Coffee\r\n', '"2,75";Coffee', ['1,50', 'Tea']],
    [1, 'Item;Price, EUR\r\nTea;1,50\r\nCoffee;2\r\n', 'Coffee;"2,75"', ['Tea', '1,50']]
  ])(
    'keeps untouched decimal commas in column %i when a data edit would change the detected delimiter',
    (column, source, edited, untouched) => {
      const document = parseCsvTextDocument(`\ufeff${source}`, ';')
      const result = mutateCsvTextDocument(document, {
        kind: 'cells',
        edits: [{ row: 2, column, value: '2,75' }]
      })
      expect(result.split('\r\n')[2]).toBe(edited)
      expect(parseCsv(result, detectCsvDelimiter('prices.csv', result)).rows[1]).toEqual(untouched)
    }
  )
  it.each([';', '\t'])(
    'keeps prices intact after filling a blank row with delimiter %j',
    (delimiter) => {
      const source = 'Item;Price, EUR\n\nTea;1,50\nMilk;3\n'.replaceAll(';', delimiter)
      const path = 'prices.csv'
      const result = mutateCsvTextDocument(
        parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
        { kind: 'cells', edits: [{ row: 1, column: 0, value: 'Drinks' }] }
      )
      expect(parseCsv(result, detectCsvDelimiter(path, result)).rows).toEqual([
        ['Item', 'Price, EUR'],
        ['Drinks'],
        ['Tea', '1,50'],
        ['Milk', '3']
      ])
    }
  )
  it('keeps prices in their cells after removing a comma from a product name', () => {
    const source = 'Item;Price, EUR\r\nTea, green;1,50\r\nCoffee;2,75\r\n'
    const path = 'prices.csv'
    const result = mutateCsvTextDocument(
      parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
      { kind: 'cells', edits: [{ row: 1, column: 0, value: 'Tea' }] }
    )
    expect(result).toBe('Item;"Price, EUR"\r\nTea;1,50\r\nCoffee;2,75\r\n')
    expect(parseCsv(result, detectCsvDelimiter(path, result)).rows[2]).toEqual(['Coffee', '2,75'])
  })
  it('keeps tab-separated prices together after adding a comma to a heading', () => {
    const source = 'Item\tPrice\r\nTea\t1,50\r\nCoffee\t2,75\r\n'
    const edit = (path: string): string =>
      mutateCsvTextDocument(parseCsvTextDocument(source, detectCsvDelimiter(path, source), path), {
        kind: 'cells',
        edits: [{ row: 0, column: 1, value: 'Price, EUR' }]
      })
    expect(edit('prices.tsv')).toBe(source.replace('Price', 'Price, EUR'))
    const result = edit('prices.csv')
    expect(parseCsv(result, detectCsvDelimiter('prices.csv', result)).rows).toEqual([
      ['Item', 'Price, EUR'],
      ['Tea', '1,50'],
      ['Coffee', '2,75']
    ])
  })
  it('keeps a comma CSV with one data row intact after editing a heading with tabs', () => {
    const source = 'Name,Price\nTea,10'
    const path = 'orders.csv'
    const result = mutateCsvTextDocument(
      parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
      { kind: 'cells', edits: [{ row: 0, column: 0, value: 'Name\tType\tGroup' }] }
    )
    expect(result).toBe('"Name\tType\tGroup",Price\nTea,10')
    expect(parseCsvTextDocument(result, detectCsvDelimiter(path, result), path).rows).toEqual([
      ['Name\tType\tGroup', 'Price'],
      ['Tea', '10']
    ])
  })
  it('keeps an untouched route together when an edit makes semicolons consistent', () => {
    const source = 'Route,Start;Via;End\r\nA,London\r\nB,Paris;Lyon;Nice\r\n'
    const document = parseCsvTextDocument(source, detectCsvDelimiter('routes.csv', source))
    const result = mutateCsvTextDocument(document, {
      kind: 'cells',
      edits: [{ row: 1, column: 1, value: 'London;Leeds;York' }]
    })
    expect(result).toBe('Route,Start;Via;End\r\nA,"London;Leeds;York"\r\nB,Paris;Lyon;Nice\r\n')
    expect(parseCsv(result, detectCsvDelimiter('routes.csv', result)).rows[2]).toEqual([
      'B',
      'Paris;Lyon;Nice'
    ])
  })
  it('quotes a remaining ambiguous column so reopening Auto does not split its values', () => {
    const document = parseCsvTextDocument('name;label,other\na;b,x', ',')
    const result = mutateCsvTextDocument(document, { kind: 'delete-columns', columns: [1] })
    expect(result).toBe('"name;label"\n"a;b"')
    expect(parseCsv(result, detectCsvDelimiter('data.csv', result)).rows).toEqual([
      ['name;label'],
      ['a;b']
    ])
  })
  it('keeps decimal-comma prices in their cells after deleting an unrelated column', () => {
    const source = 'Item;Price, EUR;Qty\nTea;1,50;1\nCoffee;2,75;2\n'
    const path = 'prices.csv'
    const result = mutateCsvTextDocument(
      parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
      { kind: 'delete-columns', columns: [2] }
    )
    expect(result).toBe('Item;"Price, EUR"\nTea;1,50\nCoffee;2,75\n')
    expect(parseCsv(result, detectCsvDelimiter(path, result)).rows).toEqual([
      ['Item', 'Price, EUR'],
      ['Tea', '1,50'],
      ['Coffee', '2,75']
    ])
  })
  it('keeps decimal-comma prices in their cells after deleting the header row', () => {
    const source = 'Item;Price\nTea;1,50\nCoffee;2,75\n'
    const path = 'prices.csv'
    const result = mutateCsvTextDocument(
      parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
      { kind: 'delete-rows', rows: [0] }
    )
    expect(result).toBe('Tea;"1,50"\nCoffee;2,75\n')
    expect(parseCsv(result, detectCsvDelimiter(path, result)).rows).toEqual([
      ['Tea', '1,50'],
      ['Coffee', '2,75']
    ])
  })
  it('quotes a remaining comma cell after deleting the header so Auto cannot split it', () => {
    const source = 'Header;Col\nTea, green\n'
    const path = 'prices.csv'
    const result = mutateCsvTextDocument(
      parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
      { kind: 'delete-rows', rows: [0] }
    )
    expect(result).toBe('"Tea, green"\n')
    expect(parseCsv(result, detectCsvDelimiter(path, result)).rows).toEqual([['Tea, green']])
  })
  it('leaves a comma CSV unchanged after deleting an unrelated column', () => {
    const source = 'Item,Price,Qty\nTea,1.50,1\nCoffee,2.75,2\n'
    const path = 'prices.csv'
    const result = mutateCsvTextDocument(
      parseCsvTextDocument(source, detectCsvDelimiter(path, source), path),
      { kind: 'delete-columns', columns: [2] }
    )
    expect(result).toBe('Item,Price\nTea,1.50\nCoffee,2.75\n')
    expect(parseCsv(result, detectCsvDelimiter(path, result)).rows[1]).toEqual(['Tea', '1.50'])
  })
  it('retains other tokens, BOM, mixed record endings and absent final newline', () => {
    const source = '\ufeff"name",note\r\n"Ada","a""b"\nBob,"two\r\nlines"\rEnd,last'
    const document = parseCsvTextDocument(source, ',')
    expect(mutateCsvTextDocument(document, { kind: 'cells', edits: [] })).toBe(source)
    const result = mutateCsvTextDocument(document, {
      kind: 'cells',
      edits: [{ row: 2, column: 0, value: 'B,ob' }]
    })
    expect(result).toBe(source.replace('Bob,', '"B,ob",'))
    expect(parseCsv(result).rows[2]).toEqual(['B,ob', 'two\r\nlines'])
  })

  it('keeps a blank LF record that a row edit places after a CR ending', () => {
    const deleted = mutateCsvTextDocument(
      parseCsvTextDocument('Name\rremove me\n\nKeep me\n', ','),
      {
        kind: 'delete-rows',
        rows: [1]
      }
    )
    expect(deleted).toBe('Name\r""\nKeep me\n')
    const inserted = mutateCsvTextDocument(parseCsvTextDocument('H\rA\n\nKeep\n', ','), {
      kind: 'insert-rows',
      at: 2,
      rows: [['new']]
    })
    expect(parseCsv(inserted).rows).toEqual([['H'], ['A'], ['new'], [''], ['Keep']])
  })

  it('closes a permissive unterminated field before adding a following row', () => {
    const result = mutateCsvTextDocument(parseCsvTextDocument('a\n"open', ','), {
      kind: 'insert-rows',
      at: 2,
      rows: [['next']]
    })
    expect(parseCsv(result).rows).toEqual([['a'], ['open'], ['next']])
  })

  it.each([
    { description: 'without a BOM', bom: '', firstToken: '"\ufeffB"' },
    { description: 'with a BOM', bom: '\ufeff', firstToken: '\ufeffB' }
  ])('preserves U+FEFF when moving a column to the front $description', ({ bom, firstToken }) => {
    const document = parseCsvTextDocument(`${bom}A,\ufeffB,"C"\r\n"01",\ufeff2,3`, ',')
    const moved = mutateCsvTextDocument(document, { kind: 'move-column', from: 1, to: 0 })
    expect(moved).toBe(`${bom}${firstToken},A,"C"\r\n\ufeff2,"01",3`)

    const reopened = parseCsvTextDocument(moved, ',')
    expect(reopened.bom).toBe(bom)
    expect(reopened.rows).toEqual([
      ['\ufeffB', 'A', 'C'],
      ['\ufeff2', '01', '3']
    ])

    const restored = mutateCsvTextDocument(reopened, { kind: 'move-column', from: 0, to: 1 })
    expect(restored).toBe(`${bom}A,${firstToken},"C"\r\n"01",\ufeff2,3`)
    const roundTrip = parseCsvTextDocument(restored, ',')
    expect(roundTrip.bom).toBe(bom)
    expect(roundTrip.rows).toEqual(document.rows)
  })

  it.each([
    {
      mutation: { kind: 'delete-columns', columns: [0] },
      output: '"\ufeffB"\n2\n',
      rows: [['\ufeffB'], ['2']]
    },
    {
      mutation: { kind: 'delete-rows', rows: [0] },
      output: '"\ufeff1",2\n',
      rows: [['\ufeff1', '2']]
    }
  ] satisfies { mutation: CsvTableMutation; output: string; rows: string[][] }[])(
    'reopens a leading U+FEFF cell as data after $mutation.kind in a BOM-less file',
    ({ mutation, output, rows }) => {
      const result = mutateCsvTextDocument(
        parseCsvTextDocument('A,\ufeffB\n\ufeff1,2\n', ','),
        mutation
      )
      expect(result).toBe(output)
      const reopened = parseCsvTextDocument(result, ',')
      expect(reopened.bom).toBe('')
      expect(reopened.rows).toEqual(rows)
    }
  )

  it('keeps a real BOM ahead of a leading U+FEFF cell after deleting the first row', () => {
    const result = mutateCsvTextDocument(parseCsvTextDocument('\ufeffA,B\n\ufeff1,2\n', ','), {
      kind: 'delete-rows',
      rows: [0]
    })
    expect(result).toBe('\ufeff\ufeff1,2\n')
    const reopened = parseCsvTextDocument(result, ',')
    expect(reopened.bom).toBe('\ufeff')
    expect(reopened.rows).toEqual([['\ufeff1', '2']])
  })

  it('adds, deletes and reorders duplicate and blank columns using positions', () => {
    const document = parseCsvTextDocument('same,,same\n"01",,"03"\n1\n', ',')
    const moved = mutateCsvTextDocument(document, { kind: 'move-column', from: 2, to: 0 })
    expect(moved).toBe('same,same,\n"03","01",\n,1,\n')
    const inserted = mutateCsvTextDocument(document, {
      kind: 'insert-column',
      at: 1,
      label: 'new,name'
    })
    expect(parseCsv(inserted).rows).toEqual([
      ['same', 'new,name', '', 'same'],
      ['01', '', '', '03'],
      ['1', '', '', '']
    ])
    const deleted = mutateCsvTextDocument(document, { kind: 'delete-columns', columns: [0, 2] })
    expect(parseCsv(deleted).rows).toEqual([[''], [''], ['']])
    expect(mutateCsvTextDocument(document, { kind: 'delete-columns', columns: [0, 1, 2] })).toBe('')
  })
})
