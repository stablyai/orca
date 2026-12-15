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
  it('quotes a remaining ambiguous column so reopening Auto does not split its values', () => {
    const document = parseCsvTextDocument('name;label,other\na;b,x', ',')
    const result = mutateCsvTextDocument(document, { kind: 'delete-columns', columns: [1] })
    expect(result).toBe('"name;label"\n"a;b"')
    expect(parseCsv(result, detectCsvDelimiter('data.csv', result)).rows).toEqual([
      ['name;label'],
      ['a;b']
    ])
  })
  it.each(['Price, EUR', 'City, State, Zip'])(
    'keeps a semicolon file semicolon-separated after a header edit adds %s',
    (header) => {
      const document = parseCsvTextDocument('Item;Price\nTea;1,50\nCoffee;2,75\n', ';')
      const result = mutateCsvTextDocument(document, {
        kind: 'cells',
        edits: [{ row: 0, column: 1, value: header }]
      })
      expect(parseCsv(result, detectCsvDelimiter('orders.csv', result)).rows).toEqual([
        ['Item', header],
        ['Tea', '1,50'],
        ['Coffee', '2,75']
      ])
    }
  )
  it('keeps a ragged semicolon file semicolon when another header cell has a bare comma', () => {
    const document = parseCsvTextDocument('Price, EUR;City, State;Z;X\n1;1,25;x;y\n2;3,5;z\n', ';')
    const result = mutateCsvTextDocument(document, {
      kind: 'cells',
      edits: [{ row: 0, column: 0, value: 'Cost, EUR' }]
    })
    expect(result).toBe('Cost, EUR;City, State;Z;X\n1;1,25;x;y\n2;3,5;z\n')
    expect(detectCsvDelimiter('orders.csv', result)).toBe(';')
  })
  it('quotes a header comma when a bare one elsewhere would tie decimal-comma rows', () => {
    const document = parseCsvTextDocument(
      'Price;City, State;Tax\nTea;1,50;0,25\nCoffee;2,75;0,50',
      ';'
    )
    const result = mutateCsvTextDocument(document, {
      kind: 'cells',
      edits: [{ row: 0, column: 0, value: 'Price, EUR' }]
    })
    expect(result).toBe('"Price, EUR";City, State;Tax\nTea;1,50;0,25\nCoffee;2,75;0,50')
    expect(detectCsvDelimiter('orders.csv', result)).toBe(';')
  })
  it('quotes a comma typed into an empty-label semicolon header', () => {
    const document = parseCsvTextDocument(';\nTea;1,50\nCoffee;2,75\n', ';')
    const result = mutateCsvTextDocument(document, {
      kind: 'cells',
      edits: [{ row: 0, column: 1, value: 'Price, EUR' }]
    })
    expect(parseCsv(result, detectCsvDelimiter('orders.csv', result)).rows).toEqual([
      ['', 'Price, EUR'],
      ['Tea', '1,50'],
      ['Coffee', '2,75']
    ])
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

  it('keeps an empty retained record when deleting the unterminated last row', () => {
    const document = parseCsvTextDocument('\nbody', ',')
    const result = mutateCsvTextDocument(document, { kind: 'delete-rows', rows: [1] })
    expect(result).toBe('""')
    expect(parseCsv(result).rows).toEqual([['']])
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
