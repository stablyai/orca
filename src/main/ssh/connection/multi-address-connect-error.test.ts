import { describe, expect, it } from 'vitest'
import { withMultiAddressConnectDetail } from './multi-address-connect-error'

describe('withMultiAddressConnectDetail', () => {
  it('names each refused address of a localhost dial and keeps its code and ssh2 level', () => {
    const refused = (address: string): Error =>
      Object.assign(new Error(`connect ECONNREFUSED ${address}`), { code: 'ECONNREFUSED' })
    const dialError = Object.assign(
      // oxlint-disable-next-line unicorn/error-message -- Node's multi-address dial error has no message.
      new AggregateError([refused('::1:22'), refused('127.0.0.1:22')]),
      { code: 'ECONNREFUSED', level: 'client-socket' }
    )

    const error = withMultiAddressConnectDetail(dialError)

    expect(error.message).toBe('connect ECONNREFUSED ::1:22; connect ECONNREFUSED 127.0.0.1:22')
    expect(error).toMatchObject({ code: 'ECONNREFUSED', level: 'client-socket' })
  })
})
