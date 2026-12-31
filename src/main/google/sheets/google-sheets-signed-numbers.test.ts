import { expect, test } from 'vitest'
import { z } from 'zod'
import type { GoogleApi } from '../google-api-client'
import { appendSheet, cellsForInput } from './google-sheets'

test('keeps signed decimal and exponent literals numeric without admitting expressions', () => {
  expect(
    cellsForInput(
      [['-1e3', '+.5', '-2.E-4', '=1+1', '+SUM(A1:A2)', '-1+2', '@SUM(A1:A2)', '-1e3+4']],
      false
    )
  ).toEqual([
    ['-1e3', '+.5', '-2.E-4', "'=1+1", "'+SUM(A1:A2)", "'-1+2", "'@SUM(A1:A2)", "'-1e3+4"]
  ])
})

async function appendedCells(locale: string | undefined, row: string[]): Promise<unknown> {
  let sent: unknown
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: 'signed-amounts-spreadsheet',
        properties: { title: 'Ledger', locale },
        sheets: [{ properties: { title: 'Ledger' } }]
      }),
    get: unexpected,
    send: async (_service, write, read) => {
      sent = z.object({ values: z.array(z.unknown()) }).parse(write.json).values[0]
      const answer = read({})
      if (answer === null) {
        throw new Error('Invalid append fixture')
      }
      return answer
    },
    bytes: unexpected
  }
  await appendSheet(api, { ref: 'signed-amounts-spreadsheet', values: [row] })
  return sent
}

// Why: as text these drop out of sums; as numbers in the wrong locale they could become formulas.
test('sends signed amounts as numbers only where the sheet locale reads them as numbers', async () => {
  const amounts = ['-$1,300.00', '-1,234.56', '-12.5%', '+15%', '-1.234,56']
  const escaped = ["'-$1,300.00", "'-1,234.56", "'-12.5%", "'+15%", "'-1.234,56"]
  expect(await appendedCells('en_US', amounts)).toEqual([
    '-$1,300.00',
    '-1,234.56',
    '-12.5%',
    '+15%',
    "'-1.234,56"
  ])
  expect(await appendedCells('de_DE', amounts)).toEqual([
    "'-$1,300.00",
    "'-1,234.56",
    "'-12.5%",
    '+15%',
    '-1.234,56'
  ])
  expect(await appendedCells(undefined, amounts)).toEqual(escaped)
  expect(await appendedCells('zz_ZZ', amounts)).toEqual(escaped)
  expect(
    await appendedCells('en_US', ['-1,2,3', '-12,34', '-$', '-5%%', '-5%+1', '+1 (555) 010-0100'])
  ).toEqual(["'-1,2,3", "'-12,34", "'-$", "'-5%%", "'-5%+1", "'+1 (555) 010-0100"])
  expect(await appendedCells('en_US', ['-2024-01-02'])).toEqual(["'-2024-01-02"])
  expect(
    await appendedCells('de_DE', ['+49.301.234.567', '+1.234,56', '+1.234,5%', '+15,5'])
  ).toEqual(["'+49.301.234.567", '+1.234,56', '+1.234,5%', '+15,5'])
})
