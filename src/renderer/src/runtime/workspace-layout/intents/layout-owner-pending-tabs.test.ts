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

/** Settles an open of this id with main's refusal, returning whether its waiter was told unconfirmed. */
function refuseAbsent(tabId: string): boolean {
  let unconfirmed: boolean | null = null
  const settle = open(tabId)
  afterPendingTab(tabId, (_outcome, told) => (unconfirmed = told))
  settle(null, 'absent')
  return unconfirmed === true
}

/** Deletes the workspace under an open of this id, returning whether its waiter was told unconfirmed. */
async function retireOpen(tabId: string): Promise<boolean> {
  let unconfirmed: boolean | null = null
  open(tabId)
  afterPendingTab(tabId, (_outcome, told) => (unconfirmed = told))
  retirePendingWorkspaceTabs(new Set([WT]), new Set())
  await Promise.resolve()
  return unconfirmed === true
}

function open(tabId: string): (outcome: string | null, reason?: NoTabReason) => void {
  return beginPendingTab(tabId, WT, tabId, { kind: 'open' })
}

describe('opens main did not apply', () => {
  afterEach(() => _resetPendingTabsForTests())

  it('are known only when main refused the open showing no tab holds the id', () => {
    open('refused')(null, 'absent')
    open('taken')(null, 'unconfirmed')
    open('not-asked')(null)
    open('applied')('applied')
    beginPendingTab('closed', WT, 'closed', { kind: 'close' })(null, 'absent')
    open('retired')
    retirePendingWorkspaceTabs(new Set([WT]), new Set())
    const ids = ['refused', 'taken', 'not-asked', 'applied', 'closed', 'retired']
    expect(ids.filter(takeRefusedTabOpen)).toEqual(['refused'])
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
    // A retired open may have been applied too: main's later refusal cannot show its id free.
    open('retired')
    retirePendingWorkspaceTabs(new Set([WT]), new Set())
    open('retired')(null, 'absent')
    expect(takeRefusedTabOpen('retired')).toBe(false)
  })

  it('tell waiters main may hold the tab when a refusal cannot show absence', () => {
    open('held')('held')
    expect(refuseAbsent('held')).toBe(true)
    expect(takeRefusedTabOpen('held')).toBe(false)
    expect(refuseAbsent('free')).toBe(false)
  })

  it('never show absence for an open retired here: a listing refresh retires it as a deletion does', async () => {
    expect(await retireOpen('retired')).toBe(true)
    expect(takeRefusedTabOpen('retired')).toBe(false)
    // A retired close is answered as before.
    let closeUnconfirmed: boolean | null = null
    beginPendingTab('closing', WT, 'closing', { kind: 'close' })
    afterPendingTab('closing', (_outcome, told) => (closeUnconfirmed = told))
    retirePendingWorkspaceTabs(new Set([WT]), new Set())
    await Promise.resolve()
    expect(closeUnconfirmed).toBe(false)
  })

  it('drop absent facts before any held one', () => {
    open('held')('held')
    for (let i = 0; i < MAX_OPEN_FACTS; i++) {
      open(`absent-${i}`)(null, 'absent')
    }
    expect(takeRefusedTabOpen('absent-0')).toBe(false)
    expect(takeRefusedTabOpen('absent-1')).toBe(true)
    expect(refuseAbsent('held')).toBe(true)
    expect(takeRefusedTabOpen('held')).toBe(false)
  })

  it('show absence no more once a held fact had to go', async () => {
    open('held')('held')
    for (let i = 0; i < MAX_OPEN_FACTS; i++) {
      open(`other-${i}`)(`other-${i}`)
    }
    // 'held' went to make room: main may still hold it, as may any id.
    expect(refuseAbsent('held')).toBe(true)
    expect(await retireOpen('held')).toBe(true)
    expect(refuseAbsent('never-opened')).toBe(true)
    expect(['held', 'never-opened'].some(takeRefusedTabOpen)).toBe(false)
    _resetPendingTabsForTests()
    expect(refuseAbsent('never-opened')).toBe(false)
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
