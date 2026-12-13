// A paired desktop/web client relayed to this desktop's WSL host must not keep it from idle-stopping
// just by following it: its open link and its client-event stream are not use, its own calls are.
import { describe, expect, it } from 'vitest'
import {
  countIdleBlockingConnections,
  isIdleExemptControlMessage
} from '../rpc/mobile/mobile-socket-idle-passive'
import { declareRelayedPhoneCapabilities, relayedLinkCapabilities } from './relayed-phone-frames'

// The capabilities a paired Mac declares to the Windows desktop: none of them passive.
const CLIENT = ['agent-session.turn-item.v1']
const streaming = (method: string) => method === 'runtime.clientEvents.subscribe'
const request = (method: string) => JSON.stringify({ id: '1', method, params: {} })

function hostSees(capabilities: readonly string[]) {
  const socket = { clientCapabilities: capabilities }
  return {
    holdsOpen: countIdleBlockingConnections([socket], (entry) => entry) > 0,
    streamIsUse: !isIdleExemptControlMessage(request('runtime.clientEvents.subscribe'), streaming),
    callIsUse: !isIdleExemptControlMessage(request('bots.list'), streaming)
  }
}

describe('a relayed client’s link to the desktop’s WSL host, as the host’s idle stop sees it', () => {
  it('neither its open link nor its client-event stream holds the host awake', () => {
    const seen = hostSees(relayedLinkCapabilities(CLIENT, 'runtime'))
    expect(seen.holdsOpen).toBe(false)
    expect(seen.streamIsUse).toBe(false)
    // The person's own calls still count, so a host in use is not stopped under them.
    expect(seen.callIsUse).toBe(true)
  })

  it('stays so after the client updates its capabilities', () => {
    const update = JSON.stringify({
      id: 'u',
      method: 'runtime.clientCapabilities.update',
      params: { clientCapabilities: CLIENT }
    })
    const declared: string[] = JSON.parse(declareRelayedPhoneCapabilities(update, 'runtime')).params
      .clientCapabilities
    expect(hostSees(declared).holdsOpen).toBe(false)
  })
})
