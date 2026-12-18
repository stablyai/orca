import { describe, expect, it } from 'vitest'
import { BotCall } from '../../shared/rpc-contract/bots-params'
import { botCallParams } from './bot-call'

describe('orca bot call params', () => {
  it('waits by default and stops waiting with --no-wait', () => {
    expect(botCallParams(new Map())).toEqual({ wait: true })
    expect(botCallParams(new Map([['no-wait', true]]))).toEqual({ wait: false })
    expect(botCallParams(new Map([['message', ' Build is red ']]))).toEqual({
      message: 'Build is red',
      wait: true
    })
  })

  it('refuses a blank or valueless --message', () => {
    expect(() => botCallParams(new Map([['message', '  ']]))).toThrow('--message')
    expect(() => botCallParams(new Map([['message', true]]))).toThrow('--message')
  })

  it('caps the spoken message on the host', () => {
    expect(BotCall.parse({ callerSessionId: 's', message: 'hi' })).toEqual({
      callerSessionId: 's',
      message: 'hi'
    })
    expect(BotCall.safeParse({ message: 'x'.repeat(501) }).success).toBe(false)
  })
})
