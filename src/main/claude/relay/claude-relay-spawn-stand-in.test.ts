import { once } from 'node:events'
import { expect, it } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../../provider-relay/fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { ClaudeRelaySpawnStandIn } from './claude-relay-spawn-stand-in'

// The chat's connection learns its input broke only from the bound child's own stdin.
it('a write the relayed agent never got is reported on that agent’s own input', async () => {
  const timedOut = new Error('Request timed out: relayWrite')
  const relay = fakeProviderRelayChannel({
    attach: async () => EMPTY_RELAY_ATTACH,
    write: async () => {
      throw timedOut
    }
  })
  const child = new RelayedProviderChild({
    channel: relay.channel,
    relayId: 'r',
    pid: 42,
    policy: () => ({ idleStopMs: null, markers: [] })
  })
  await child.start(0)
  const standIn = new ClaudeRelaySpawnStandIn()
  standIn.stdin.on('error', () => {})
  standIn.bind(child)
  const reported = once(child.stdin, 'error')

  standIn.stdin.write('{"type":"user"}\n')

  await expect(reported).resolves.toEqual([timedOut])
})
