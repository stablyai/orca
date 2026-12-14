import { describe, expect, it } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { resolveHostEndpointEdit } from './host-endpoint-edit'

const resolve = (stored: string, input: string) => resolveHostEndpointEdit(stored, input, translate)

describe('resolveHostEndpointEdit', () => {
  it('takes an explicit port as a change to an address saved without one', () => {
    for (const input of ['ws://desk.example:6768', 'desk.example:6768']) {
      expect(resolve('ws://desk.example', input)).toEqual({
        kind: 'changed',
        endpoint: 'ws://desk.example:6768'
      })
    }
    expect(resolve('ws://desk.example', 'desk.example')).toEqual({
      kind: 'unchanged',
      endpoint: 'ws://desk.example'
    })
    // The port a saved address is dialed on when it names none is no change.
    expect(resolve('wss://desk.example', 'desk.example:443').kind).toBe('unchanged')
    expect(resolve('wss://desk.example', 'desk.example:6768')).toEqual({
      kind: 'changed',
      endpoint: 'wss://desk.example:6768'
    })
  })

  it('keeps the saved port and WebSocket route when only the host is edited', () => {
    expect(resolve('wss://alpha.example.invalid:7443/orca', 'other.example.invalid')).toEqual({
      kind: 'changed',
      endpoint: 'wss://other.example.invalid:7443/orca'
    })
    expect(resolve('wss://alpha.example.invalid:7443/orca', 'alpha.example.invalid:7443')).toEqual({
      kind: 'unchanged',
      endpoint: 'wss://alpha.example.invalid:7443/orca'
    })
    expect(resolve('wss://alpha.example.invalid:7443/orca', 'other.example.invalid:0').kind).toBe(
      'invalid'
    )
  })
})
