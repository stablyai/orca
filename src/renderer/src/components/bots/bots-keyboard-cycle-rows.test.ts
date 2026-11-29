import { describe, expect, it } from 'vitest'
import { botRowRevealPlan, botsListIsCyclable, planBotsCycleRows } from './bots-keyboard-cycle-rows'

describe('planBotsCycleRows', () => {
  it('opens each row as the workspace it shows, on the computer it runs on', () => {
    const lines: Record<string, string[]> = {
      // Lines name their computer, or none: those run on their bot's.
      'local/bot-a': ['local|wt-1', '|wt-2', 'runtime:server-1|wt-3'],
      'runtime:server-1/bot-b': ['|wt-4']
    }
    const rows = planBotsCycleRows(
      [
        { entryKey: 'local/bot-a', homeId: 'home-a', hostId: 'local' },
        { entryKey: 'runtime:server-1/bot-b', homeId: 'home-b', hostId: 'runtime:server-1' }
      ],
      (entryKey) => lines[entryKey] ?? []
    )
    expect(
      rows.map((row) => [row.owner.entryKey, row.lineIdentity, row.worktreeId, row.executionHostId])
    ).toEqual([
      ['local/bot-a', null, 'folder:home-a', 'local'],
      ['local/bot-a', 'local|wt-1', 'wt-1', 'local'],
      ['local/bot-a', '|wt-2', 'wt-2', 'local'],
      ['local/bot-a', 'runtime:server-1|wt-3', 'wt-3', 'runtime:server-1'],
      ['runtime:server-1/bot-b', null, 'folder:home-b', 'runtime:server-1'],
      // A paired server's line that names no computer must not open on this one.
      ['runtime:server-1/bot-b', '|wt-4', 'wt-4', 'runtime:server-1']
    ])
  })
})

describe('botsListIsCyclable', () => {
  it('counts the rows only while the list shows them', () => {
    const shown = { shown: true, mounted: true, underSearchResults: false }
    // An open search with no query yet leaves the list showing.
    expect(botsListIsCyclable(shown)).toBe(true)
    expect(botsListIsCyclable({ ...shown, underSearchResults: true })).toBe(false)
    expect(botsListIsCyclable({ ...shown, shown: false })).toBe(false)
    expect(botsListIsCyclable({ ...shown, mounted: false })).toBe(false)
  })
})

describe('botRowRevealPlan', () => {
  it('jumps the virtual list only for a row it has not mounted', () => {
    expect(botRowRevealPlan({ mounted: true, canSeek: true })).toBe('reveal')
    expect(botRowRevealPlan({ mounted: false, canSeek: true })).toBe('jump-then-reveal')
    expect(botRowRevealPlan({ mounted: false, canSeek: false })).toBe('none')
  })
})
