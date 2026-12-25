import { describe, expect, it } from 'vitest'
import { planBotsCycleRows } from './bots-keyboard-cycle-rows'

describe('planBotsCycleRows', () => {
  it("gives one stop per bot, opening its home on the bot's own computer", () => {
    const rows = planBotsCycleRows([
      { entryKey: 'local/bot-a', homeId: 'home-a', hostId: 'local' },
      { entryKey: 'runtime:server-1/bot-b', homeId: 'home-b', hostId: 'runtime:server-1' },
      // The same home id on this computer and a paired server is two stops.
      { entryKey: 'runtime:server-1/bot-c', homeId: 'home-a', hostId: 'runtime:server-1' }
    ])
    expect(rows.map((row) => [row.owner.entryKey, row.worktreeId, row.executionHostId])).toEqual([
      ['local/bot-a', 'folder:home-a', 'local'],
      ['runtime:server-1/bot-b', 'folder:home-b', 'runtime:server-1'],
      ['runtime:server-1/bot-c', 'folder:home-a', 'runtime:server-1']
    ])
  })
})
