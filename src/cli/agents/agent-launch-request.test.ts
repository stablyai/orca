import { describe, expect, it } from 'vitest'
import { readCliAgentLaunch, readCliCustomAcpLaunch } from './agent-launch-request'

describe('readCliAgentLaunch', () => {
  it('rejects empty, blank, and valueless --model flags instead of using defaults', () => {
    for (const value of ['', '   ', true] as const) {
      expect(() =>
        readCliAgentLaunch(new Map<string, string | boolean>([['model', value]]), 'claude', {
          createsWorktree: false
        })
      ).toThrow('Missing value for --model')
    }
  })

  it('rejects empty, blank, and valueless --effort flags instead of dropping effort', () => {
    for (const value of ['', '   ', true] as const) {
      expect(() =>
        readCliAgentLaunch(
          new Map<string, string | boolean>([
            ['model', 'opus'],
            ['effort', value]
          ]),
          'claude',
          { createsWorktree: false }
        )
      ).toThrow('Missing value for --effort')
    }
  })

  it('trims valid --model and --effort values and keeps absent flags optional', () => {
    expect(readCliAgentLaunch(new Map(), 'claude', { createsWorktree: false })).toEqual({
      agent: 'claude'
    })
    expect(
      readCliAgentLaunch(
        new Map([
          ['model', ' opus '],
          ['effort', ' high ']
        ]),
        'claude',
        { createsWorktree: false }
      )
    ).toEqual({
      agent: 'claude',
      sessionOptions: { model: 'opus', effort: 'high' }
    })
  })
})

describe('readCliCustomAcpLaunch', () => {
  it('rejects empty, blank, and valueless --model and --effort flags', () => {
    for (const value of ['', '   ', true] as const) {
      expect(() =>
        readCliCustomAcpLaunch(new Map<string, string | boolean>([['model', value]]))
      ).toThrow('Missing value for --model')
      expect(() =>
        readCliCustomAcpLaunch(new Map<string, string | boolean>([['effort', value]]))
      ).toThrow('Missing value for --effort')
    }
  })

  it('trims valid --model and --effort values and keeps absent flags optional', () => {
    expect(readCliCustomAcpLaunch(new Map())).toEqual({})
    expect(
      readCliCustomAcpLaunch(
        new Map([
          ['model', ' luna-pro '],
          ['effort', ' high ']
        ])
      )
    ).toEqual({ model: 'luna-pro', effort: 'high' })
  })
})
