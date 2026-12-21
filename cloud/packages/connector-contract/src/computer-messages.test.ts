import { describe, expect, it } from 'vitest'
import {
  ComputerOpenAnswerSchema,
  ComputerOpenAskSchema,
  ComputerOpenStateSchema,
  ComputerRegisterRequestSchema,
  ComputerRegisterSchema,
  ComputersSchema
} from './computer-messages.js'
import { ConnectorDeliverySchema } from './delivery-messages.js'
import { ConnectorShareAcceptRequestSchema, ConnectorSharesMineSchema } from './share-messages.js'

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
    const ask = { v: 1, sealKey: key, deviceName: "Alex's iPhone" }
    const accept = { v: 1, sealKey: key, devicePublicKey: key }
    expect(ComputerRegisterRequestSchema.parse({ ...register, ...forged })).toEqual(register)
    expect(ComputerOpenAskSchema.parse({ ...ask, ...forged })).toEqual(ask)
    expect(ConnectorShareAcceptRequestSchema.parse({ ...accept, ...forged })).toEqual(accept)
  })

  it('never reads an answer without a whole removed list as one, and skips only an unreadable request', () => {
    expect(ComputerRegisterSchema.parse(registered)).toEqual(registered)
    const { removedSessionIds: _removed, ...unlisted } = registered
    expect(ComputerRegisterSchema.safeParse(unlisted).success).toBe(false)
    expect(ComputerRegisterSchema.safeParse({ ...registered, removedSessionIds: ['rtf_lost', 7] }).success).toBe(false)
    const { accountId: _account, ...unnamed } = openRequest
    const mixed = { ...registered, openRequests: [unnamed, { future: true }, openRequest] }
    expect(ComputerRegisterSchema.parse(mixed).openRequests).toEqual([openRequest])
  })

  it('takes newer fields and codes everywhere', () => {
    const listed = { computerId: 'c1', ...computer, online: false, lastActiveAt: 1, unavailable: 'a_newer_reason' }
    expect(ComputersSchema.parse({ v: 1, computers: [{ ...listed, future: 1 }], future: 1 })).toEqual({
      v: 1,
      computers: [listed]
    })
    expect(ComputerRegisterSchema.parse({ ...registered, future: 1, wake: { future: true } })).toEqual(registered)
    const refused = { state: 'refused', reason: 'a_newer_reason' }
    const opened = { state: 'opened', sealedCode: 'c2VhbGVk' }
    for (const answer of [refused, opened]) {
      expect(ComputerOpenAnswerSchema.parse({ ...answer, future: 1 })).toEqual(answer)
      expect(ComputerOpenStateSchema.parse({ ...answer, future: 1 })).toEqual(answer)
    }
    expect(ComputerOpenAnswerSchema.safeParse({ state: 'waiting' }).success).toBe(false)
  })
})

describe('shares for a phone account', () => {
  it('carries the phone mark to the host, and reads an accept and a share without the new fields', () => {
    const accept = {
      kind: 'share_accept',
      deliveryId: 'd1',
      seq: 1,
      expiresAt: 1,
      conversation: { source: 'orca', externalId: 's1' },
      shareId: 's1',
      botId: 'bot-1',
      accountId: 'acct-1',
      devicePublicKey: key,
      sealKey: key
    }
    expect(ConnectorDeliverySchema.parse(accept)).toEqual(accept)
    expect(ConnectorDeliverySchema.parse({ ...accept, phone: true })).toEqual({ ...accept, phone: true })
    // Never read as a computer's accept, which gets more than chat.
    expect(ConnectorDeliverySchema.safeParse({ ...accept, phone: false }).success).toBe(false)
    const share = {
      shareId: 's1',
      botId: 'bot-1',
      botName: 'Atlas',
      ownerName: 'Maya',
      hostOnline: true,
      state: 'needs-accept',
      held: []
    }
    for (const entry of [share, { ...share, ownerNeedsUpdate: true }]) {
      expect(ConnectorSharesMineSchema.parse({ v: 1, shares: [entry] }).shares).toEqual([entry])
    }
  })
})
