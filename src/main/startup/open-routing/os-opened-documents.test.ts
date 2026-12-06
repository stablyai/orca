import { expect, it } from 'vitest'
import { documentPathsFromArguments } from './os-opened-documents'

it('accepts absolute Excel workbook paths from macOS without changing other platforms', () => {
  expect(
    documentPathsFromArguments(
      ['/tmp/Report.XLSX', 'file:///tmp/Half%20year.xlsx', '/tmp/Report.xlsm', 'relative.xlsx'],
      'darwin'
    )
  ).toEqual(['/tmp/Report.XLSX', '/tmp/Half year.xlsx'])
  expect(documentPathsFromArguments(['/tmp/Report.xlsx', '/tmp/Report.csv'], 'linux')).toEqual([
    '/tmp/Report.csv'
  ])
  expect(
    documentPathsFromArguments(['C:\\Reports\\Report.xlsx', 'C:\\Reports\\Report.tsv'], 'win32')
  ).toEqual(['C:\\Reports\\Report.tsv'])
})
