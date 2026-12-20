import { describe, expect, it } from 'vitest'
import { expectOwnSplitPane, takeOwnSplitPane } from './layout-owner-pane-intents'

const TAB = 'tab-1'
const LEAF_A = '11111111-1111-4111-8111-111111111111'

describe('own split intents', () => {
  it('a released split does not take a newer split of the same pane with it', () => {
    const releaseFailed = expectOwnSplitPane(TAB, LEAF_A)
    const releaseNewer = expectOwnSplitPane(TAB, LEAF_A)

    releaseFailed()
    expect(takeOwnSplitPane(TAB, [LEAF_A])).toBe(true)
    expect(takeOwnSplitPane(TAB, [LEAF_A])).toBe(false)
    releaseNewer()
  })

  it('a live release drops its own split', () => {
    const release = expectOwnSplitPane(TAB, LEAF_A)

    release()
    expect(takeOwnSplitPane(TAB, [LEAF_A])).toBe(false)
  })
})
