import { describe, expect, it } from 'vitest'
import {
  ComputerOpenAskSchema,
  ComputerRegisterRequestSchema,
  ComputerRegisterSchema
} from './computer-messages.js'
import { ConnectorShareAcceptRequestSchema } from './share-messages.js'

const key = Buffer.alloc(32, 7).toString('base64')
const computer = { name: 'Studio Mac', platform: 'darwin', publicKey: key }
const openRequest = {
  requestId: 'open-1',
  accountId: 'acct-1',
  sessionId: 'rtf_phone',
  sealKey: key,
  deviceName: "Alex's iPhone",
  expiresAt: 1_900_000_120_000
}
const registered = {
  v: 1,
  serverNow: 1_900_000_000_000,
  openRequests: [openRequest],
  removedSessionIds: ['rtf_lost']
}

describe('computer messages', () => {
  it('drops an account or sign-in a caller puts in a request', () => {
    const forged = { accountId: 'acct-2', sessionId: 'rtf_other', phone: true }
    const register = { v: 1, ...computer }
    const ask = { v: 1, sealKey: key, phonePass: 'a.b.c', deviceName: "Alex's iPhone" }
    const accept = { v: 1, sealKey: key, devicePublicKey: key }
    expect(ComputerRegisterRequestSchema.parse({ ...register, ...forged })).toEqual(register)
    expect(ComputerOpenAskSchema.parse({ ...ask, ...forged })).toEqual(ask)
    expect(ConnectorShareAcceptRequestSchema.parse({ ...accept, ...forged })).toEqual(accept)
  })

  it('never reads an answer without a readable removed list as one, and skips only an unreadable request', () => {
    expect(ComputerRegisterSchema.parse(registered)).toEqual(registered)
    const { removedSessionIds: _removed, ...unlisted } = registered
    expect(ComputerRegisterSchema.safeParse(unlisted).success).toBe(false)
    expect(
      ComputerRegisterSchema.safeParse({ ...registered, removedSessionIds: ['rtf_lost', 7] })
        .success
    ).toBe(false)
    const { accountId: _account, ...unnamed } = openRequest
    // A pass that can't be read is none, so the computer still refuses that phone by name.
    const unreadable = { ...openRequest, phonePass: 7 }
    const read = ComputerRegisterSchema.parse({ ...registered, openRequests: [unreadable] })
    expect(read.openRequests).toEqual([openRequest])
    const mixed = { ...registered, openRequests: [unnamed, { future: true }, openRequest] }
    expect(ComputerRegisterSchema.parse(mixed).openRequests).toEqual([openRequest])
  })
})
