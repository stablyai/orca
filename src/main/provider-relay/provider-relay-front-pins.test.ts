import { expect, it } from 'vitest'
import {
  launchProviderRelayFrontPin,
  pinProviderRelayFront,
  stageProviderRelayFrontGrant,
  takeProviderRelayFrontPin
} from './provider-relay-front-pins'

const grant = (owner: string) => ({ owner, token: `token-${owner}`, folders: {} })

// STA-19403: an earlier launch of the chat that settles late never takes or clears a later one's pin.
it('keeps each overlapping launch of one chat on its own front and grants', () => {
  const first = { chatKey: 'chat', spawnToken: 'spawn-1' }
  const second = { chatKey: 'chat', spawnToken: 'spawn-2' }
  stageProviderRelayFrontGrant(first, 'daemon-a', grant('bot-1'))
  pinProviderRelayFront(first, 'daemon-a')
  stageProviderRelayFrontGrant(second, 'daemon-b', grant('bot-2'))
  pinProviderRelayFront(second, 'daemon-b')
  // The first launch ends (failed or superseded) after the second resolved its tools.
  expect(takeProviderRelayFrontPin(first)).toBe('daemon-a')
  const env = { ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-2' }
  expect(launchProviderRelayFrontPin({ chatKey: 'chat', only: 'spawn' }, env)).toEqual({
    daemonInstance: 'daemon-b',
    kept: { grants: [grant('bot-2')] }
  })
  expect(launchProviderRelayFrontPin({ chatKey: 'chat', only: 'spawn' }, env)).toBeNull()
})
