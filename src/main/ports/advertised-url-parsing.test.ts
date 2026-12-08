import { expect, it } from 'vitest'
import { extractUrlCandidates, stripTerminalControls } from './advertised-url-parsing'

it('keeps the closing bracket of IPv6 hosts while trimming trailing punctuation', () => {
  expect(
    extractUrlCandidates(
      'http://[::1] (http://[::1]). [https://[::1]] http://localhost] http://[::1]/x]'
    ).map(String)
  ).toEqual([
    'http://[::1]/',
    'http://[::1]/',
    'https://[::1]/',
    'http://localhost/',
    'http://[::1]/x'
  ])
})

it('strips whole non-CSI escapes such as tput sgr0 charset reset and DECSC/DECRC', () => {
  const line =
    'Local: \x1b[1mhttp://localhost:3000\x1b(B\x1b[m \x1b7http://localhost:5173/app\x1b8\n'
  expect(extractUrlCandidates(stripTerminalControls(line)).map(String)).toEqual([
    'http://localhost:3000/',
    'http://localhost:5173/app'
  ])
})
