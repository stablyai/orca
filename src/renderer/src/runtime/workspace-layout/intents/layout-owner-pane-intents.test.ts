import { describe, expect, it } from 'vitest'
import { expectOwnSplitPane, takeOwnSplitPane } from './layout-owner-pane-intents'

const TAB = 'tab-1'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const FOREIGN_LEAF = '33333333-3333-4333-8333-333333333333'

const addedFromA = (newLeafId: string) => ({ newLeafId, sourceLeafIds: [LEAF_A] })

describe('own split intents', () => {
  it('a failed split does not take a newer split of the same pane with it', () => {
    const settleFailed = expectOwnSplitPane(TAB, LEAF_A)
    expectOwnSplitPane(TAB, LEAF_A)

    settleFailed()
    expect(takeOwnSplitPane(TAB, addedFromA(LEAF_B))).toEqual([LEAF_A])
    expect(takeOwnSplitPane(TAB, addedFromA(FOREIGN_LEAF))).toBeNull()
  })

  it('a split whose reply named its pane ignores a foreign split of the same pane', () => {
    const settle = expectOwnSplitPane(TAB, LEAF_A)

    settle(LEAF_B)
    expect(takeOwnSplitPane(TAB, addedFromA(FOREIGN_LEAF))).toBeNull()
    expect(takeOwnSplitPane(TAB, addedFromA(LEAF_B))).toEqual([LEAF_A])
  })
})
