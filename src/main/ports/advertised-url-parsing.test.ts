import { expect, it } from 'vitest'
import { classifyHost, extractUrlCandidates, stripTerminalControls } from './advertised-url-parsing'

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

it('classifies the 127.0.0.0/8 IPv4 loopback block as loopback', () => {
  expect(classifyHost('127.0.0.2')).toBe('loopback')
  expect(classifyHost('127.255.255.254')).toBe('loopback')
  expect(classifyHost('127.example.com')).toBe('custom')
})

it('matches IPv6 ULA (fc00::/7) by 16-bit first hextet instead of string prefix', () => {
  for (const host of ['[fc00::1]', '[fdff::1]', '[fe80::1]']) {
    expect(classifyHost(host)).toBe('private-ip')
  }
  for (const host of ['[fc::1]', '[fd1::1]', '[fec0::1]']) {
    expect(classifyHost(host)).toBe('public-ip')
  }
})
