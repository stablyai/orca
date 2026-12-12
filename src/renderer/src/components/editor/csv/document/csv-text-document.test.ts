import { describe, expect, it } from 'vitest'
import { parseCsv } from './csv-parse'
import { detectCsvDelimiter } from './csv-delimiter-detection'
import { mutateCsvTextDocument, parseCsvTextDocument } from './csv-text-document'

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
    'round-trips a semicolon CSV after changing a header to %s',
    (label) => {
      const source = 'Item;Price\nTea;1,50\nCoffee;2,75\n'
      const filePath = 'orders.csv'
      const document = parseCsvTextDocument(source, detectCsvDelimiter(filePath, source))
      const result = mutateCsvTextDocument(document, {
        kind: 'cells',
        edits: [{ row: 0, column: 1, value: label }]
      })
      const reopened = parseCsvTextDocument(result, detectCsvDelimiter(filePath, result))

      expect(reopened.delimiter).toBe(';')
      expect(reopened.rows).toEqual([
        ['Item', label],
        ['Tea', '1,50'],
        ['Coffee', '2,75']
      ])
      expect(result).toBe(`Item;"${label}"\nTea;1,50\nCoffee;2,75\n`)
    }
  )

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
