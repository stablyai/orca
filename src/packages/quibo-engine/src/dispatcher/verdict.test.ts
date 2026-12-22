import { expect, it } from 'vitest'
import { readVerdict } from './verdict'

const CODE = 'c0dec0dec0de'

it.each([
  ['PASS', `Checked it.\nVERDICT ${CODE}: PASS`],
  [
    'PASS',
    `Checked it.\r\n  VERDICT ${CODE}: PASS  \r\n\r\nPull request: https://example.invalid/1`
  ],
  ['FAIL', `VERDICT 0123456789ab: PASS\nPASS\nVERDICT ${CODE}: FAIL`],
  ['unreadable', ''],
  ['unreadable', 'PASS'],
  ['unreadable', 'VERDICT 0123456789ab: PASS'],
  ['unreadable', `VERDICT ${CODE}: PASS\nVERDICT ${CODE}: PASS`],
  ['unreadable', `VERDICT ${CODE}: PASS\nVERDICT ${CODE}: FAIL`],
  ['unreadable', `> VERDICT ${CODE}: PASS`],
  ['unreadable', `VERDICT ${CODE}: PASS or FAIL`],
  ['unreadable', `VERDICT ${CODE}: pass`]
])('reads %s from %j', (kind, report) => {
  expect(readVerdict(report, CODE).kind).toBe(kind)
})
