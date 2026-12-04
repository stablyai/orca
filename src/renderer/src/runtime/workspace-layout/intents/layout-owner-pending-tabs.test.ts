import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetPendingTabsForTests,
  afterPendingTab,
  beginPendingTab,
  MAX_OPEN_FACTS,
  retirePendingWorkspaceTabs,
  takeRefusedTabOpen,
  type NoTabReason
} from './layout-owner-pending-tabs'

const WT = 'repo-1::/work/one'

function open(tabId: string): (outcome: string | null, reason?: NoTabReason) => void {
  return beginPendingTab(tabId, WT, tabId, { kind: 'open' })
}

describe('opens main did not apply', () => {
  afterEach(() => _resetPendingTabsForTests())

  it('are known only when main refused the open showing no tab holds the id, or its workspace was deleted', () => {
    open('refused')(null, 'absent')
    open('taken')(null, 'unconfirmed')
    open('not-asked')(null)
    open('applied')('applied')
    beginPendingTab('closed', WT, 'closed', { kind: 'close' })(null, 'absent')
    open('retired')
    retirePendingWorkspaceTabs(new Set([WT]), new Set())
    const ids = ['refused', 'taken', 'not-asked', 'applied', 'closed', 'retired']
    expect(ids.filter(takeRefusedTabOpen)).toEqual(['refused', 'retired'])
  })

  it('tell waiters main may hold the tab only when the reason says so', () => {
    const answers: [string | null, boolean][] = []
    const settle = open('taken')
    afterPendingTab('taken', (outcome, unconfirmed) => answers.push([outcome, unconfirmed]))
    settle(null, 'unconfirmed')
    const refused = open('refused')
    afterPendingTab('refused', (outcome, unconfirmed) => answers.push([outcome, unconfirmed]))
    refused(null, 'absent')
    expect(answers).toEqual([
      [null, true],
      [null, false]
    ])
  })

  it('are taken once, and forgotten when the tab opens again', () => {
    open('once')(null, 'absent')
    expect(takeRefusedTabOpen('once')).toBe(true)
    expect(takeRefusedTabOpen('once')).toBe(false)
    open('reopened')(null, 'absent')
    open('reopened')
    expect(takeRefusedTabOpen('reopened')).toBe(false)
  })

  it('never come from a refusal once main may hold a tab under the id', () => {
    // Main applied an earlier open, or said the id is taken, or its call failed.
    open('applied')('applied')
    open('applied')(null, 'absent')
    expect(takeRefusedTabOpen('applied')).toBe(false)
    open('taken')(null, 'unconfirmed')
    open('taken')(null, 'absent')
    expect(takeRefusedTabOpen('taken')).toBe(false)
    // A later open replaced one main had not answered: that one may still be applied.
    open('replaced')
    open('replaced')(null, 'absent')
    expect(takeRefusedTabOpen('replaced')).toBe(false)
    // Nor does deleting a later open's workspace say the earlier tab is gone.
    open('retired')('retired')
    open('retired')
    retirePendingWorkspaceTabs(new Set([WT]), new Set())
    expect(takeRefusedTabOpen('retired')).toBe(false)
  })

  it('stay bounded, the oldest going first', () => {
    for (let i = 0; i <= MAX_OPEN_FACTS; i++) {
      open(`tab-${i}`)(null, 'absent')
    }
    expect(takeRefusedTabOpen('tab-0')).toBe(false)
    expect(takeRefusedTabOpen('tab-1')).toBe(true)
    expect(takeRefusedTabOpen(`tab-${MAX_OPEN_FACTS}`)).toBe(true)
  })
})
