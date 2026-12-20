import { expect, it } from 'vitest'
import { parseWindowsNativeListeners } from './windows-native-listeners'

it('accepts only a complete Windows listener snapshot, including the last port digit', () => {
  const snapshot = '2\n0 0.0.0.0:135\n4712 [fe80::1%12]:65535\n'
  expect(parseWindowsNativeListeners(snapshot)).toEqual([
    { host: '0.0.0.0', port: 135, pid: 0 },
    { host: 'fe80::1%12', port: 65535, pid: 4712 }
  ])
  for (let end = 0; end < snapshot.length; end++) {
    expect(parseWindowsNativeListeners(snapshot.slice(0, end))).toBeUndefined()
  }
  expect(parseWindowsNativeListeners('2\n0 0.0.0.0:135\n4712 [::1]:65536\n')).toBeUndefined()
})
