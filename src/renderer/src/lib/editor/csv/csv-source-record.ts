import { parseCsv } from './csv-parse'
import type { CsvTextDocument } from './csv-text-document'

export function csvRecordTokens(document: CsvTextDocument, row: number): readonly string[] {
  const source = document.source.slice(document.starts[row], document.contentEnds[row])
  // A blank record has one decoded field but no source tokens.
  if (source && !source.includes('"')) {
    return document.rows[row]!
  }
  const tokens: string[] = []
  parseCsv(source, document.delimiter, {
    stripBom: false,
    onField: (start, end) => tokens.push(source.slice(start, end))
  })
  return tokens
}
