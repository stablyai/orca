// Update-safety invariant: a census names the protocol of every daemon holding work, including a
// newer Orca's daemon reached only for its kept chats, so a forced update's crossing check can
// verify the daemon a surviving chat runs under instead of refusing it as unknown.
import { expect, it } from 'vitest'
import { collectOrcadTerminalCensus } from './orcad-terminal-census'

it('names a relay-only newer daemon keeping a chat after a downgrade', async () => {
  const census = await collectOrcadTerminalCensus(
    0,
    async () => [{ protocolVersion: 7, sessions: [], liveRelays: 0, runningRelays: 0 }],
    async () => 0,
    async () => new Map([[9, 1]])
  )
  expect(census).toMatchObject({
    liveSessions: 1,
    liveRelays: 1,
    daemonProtocolVersion: 9,
    daemonProtocolVersions: [9]
  })
})
