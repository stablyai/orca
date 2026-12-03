import { expect, it } from 'vitest'
import { botRosterFields } from '../../shared/bot-roster'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { readPairedBotRosters, withPairedBotRosters } from './paired-bot-rosters'

it('keeps connector handles across the paired roster wire while salvaging older or invalid entries', async () => {
  const current = {
    ...botRosterFields(makeTestBot({ id: 'current', handle: 'release-scout' })),
    specialty: null
  }
  const wire = JSON.stringify({
    bots: [
      current,
      { ...current, id: 'older', handle: undefined },
      { ...current, id: 'invalid', handle: 'UPPER' }
    ]
  })
  const rosters = await readPairedBotRosters({
    listOrchestrationWorkerServers: async () => [{ environmentId: 'remote', name: 'Remote' }],
    callOrchestrationWorkerServer: async () => JSON.parse(wire)
  })
  const usable = withPairedBotRosters([], rosters)
  expect(usable.unreachable).toEqual([])
  expect(usable.bots.map(({ id, handle, server }) => ({ id, handle, server }))).toEqual([
    { id: 'current', handle: 'release-scout', server: { name: 'Remote', on: 'Remote' } },
    { id: 'older', handle: undefined, server: { name: 'Remote', on: 'Remote' } },
    { id: 'invalid', handle: undefined, server: { name: 'Remote', on: 'Remote' } }
  ])
})
