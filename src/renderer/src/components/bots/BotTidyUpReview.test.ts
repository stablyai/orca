import { describe, expect, it } from 'vitest'
import { tidyUpRunMeta } from './BotTidyUpReview'

function runThatRead(chats: number): Parameters<typeof tidyUpRunMeta>[0] {
  return {
    at: new Date(2026, 11, 1, 13, 55).getTime(),
    tookMs: 2 * 60_000,
    chats,
    rowId: null,
    learned: [],
    replaced: [],
    filed: [],
    moved: 0,
    merged: 0,
    undone: false
  }
}

describe('tidyUpRunMeta', () => {
  it('uses the singular for one chat and the plural otherwise', () => {
    expect(tidyUpRunMeta(runThatRead(1)).split(' · ')[1]).toBe('read 1 chat')
    expect(tidyUpRunMeta(runThatRead(2)).split(' · ')[1]).toBe('read 2 chats')
  })
})
