import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetPendingTabsForTests,
  beginPendingTab,
  MAX_REFUSED_OPENS,
  retirePendingWorkspaceTabs,
  takeRefusedTabOpen
} from './layout-owner-pending-tabs'

const WT = 'repo-1::/work/one'

function open(tabId: string): (outcome: string | null, unconfirmed?: boolean) => void {
  return beginPendingTab(tabId, WT, tabId, { kind: 'open' })
}

describe('opens main did not apply', () => {
  afterEach(() => _resetPendingTabsForTests())

  it('are known only when main refused the open or its workspace was deleted', () => {
    open('refused')(null)
    open('failed')(null, true)
    open('applied')('applied')
    beginPendingTab('closed', WT, 'closed', { kind: 'close' })(null)
    open('retired')
    retirePendingWorkspaceTabs(new Set([WT]), new Set())
    expect(
      ['refused', 'failed', 'applied', 'closed', 'retired'].filter(takeRefusedTabOpen)
    ).toEqual(['refused', 'retired'])
  })

  it('are taken once, and forgotten when the tab opens again', () => {
    open('once')(null)
    expect(takeRefusedTabOpen('once')).toBe(true)
    expect(takeRefusedTabOpen('once')).toBe(false)
    open('reopened')(null)
    open('reopened')
    expect(takeRefusedTabOpen('reopened')).toBe(false)
  })

  it('stay bounded, the oldest going first', () => {
    for (let i = 0; i <= MAX_REFUSED_OPENS; i++) {
      open(`tab-${i}`)(null)
    }
    expect(takeRefusedTabOpen('tab-0')).toBe(false)
    expect(takeRefusedTabOpen('tab-1')).toBe(true)
    expect(takeRefusedTabOpen(`tab-${MAX_REFUSED_OPENS}`)).toBe(true)
  })
})
