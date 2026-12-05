import { describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../connection/types'
import { getOptionalServePort } from './serve-port-flag'

describe('getOptionalServePort', () => {
  it.each([' ', '\t'])('rejects a whitespace-only port %j', (port) => {
    expect(() => getOptionalServePort(new Map([['port', port]]))).toThrow(RuntimeClientError)
  })

  it('distinguishes automatic port selection from an omitted port', () => {
    expect(getOptionalServePort(new Map([['port', '0']]))).toBe('0')
    expect(getOptionalServePort(new Map())).toBeNull()
  })
})
