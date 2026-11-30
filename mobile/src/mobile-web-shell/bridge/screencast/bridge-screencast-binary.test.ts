import { expect, it } from 'vitest'
import { readBridgeHostMessage } from '../protocol/bridge-envelope'

it('admits only a private relative URL in a screencast URL event', () => {
  const event = {
    v: 1,
    type: 'event',
    id: 'AAAAAAAAAAAAAAAAAAAAAA',
    seq: 1,
    binary: {
      url: '/screencast-frame/d0923211-f6a2-4ecf-891e-138b7ca2f620',
      format: 'jpeg',
      frameSeq: 42,
      metadata: {}
    }
  }
  expect(readBridgeHostMessage(JSON.stringify(event)).ok).toBe(true)
  event.binary.url = 'https://other.invalid' + event.binary.url
  expect(readBridgeHostMessage(JSON.stringify(event)).ok).toBe(false)
})
