import { expect, it } from 'vitest'
import { getOptionalServePort } from './serve-port-flag'

it('rejects a whitespace-only CLI serve port', () => {
  expect(() => getOptionalServePort(new Map([['port', ' ']]))).toThrow(/Invalid --port value/)
})
