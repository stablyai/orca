import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  askMainToStartPane,
  claimFreshPaneStart,
  notePaneStartedByMainForWindow,
  paneStartOwner,
  resetPaneStartOwnersForTests,
  settlePaneStartOwner,
  startPaneAtFirstConnect,
  takePaneStartAtFirstConnect,
  whenPaneStartOwnerSettles
} from './pane-start-owner'

vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'

describe('pane start owner latch', () => {
  beforeEach(() => resetPaneStartOwnersForTests())

  it('settles once, from asking only, and wakes every waiting connect', () => {
    askMainToStartPane(paneKey)
    const woken: string[] = []
    whenPaneStartOwnerSettles(paneKey, () => woken.push('first'))
    const dropped = whenPaneStartOwnerSettles(paneKey, () => woken.push('dropped'))
    dropped()
    whenPaneStartOwnerSettles(paneKey, () => woken.push('remounted'))

    settlePaneStartOwner(paneKey, 'window')
    // Main's later answer cannot take back a start the window already ran.
    settlePaneStartOwner(paneKey, 'main')
    expect(paneStartOwner(paneKey)).toBe('window')
    expect(woken).toEqual(['first', 'remounted'])

    askMainToStartPane('other:22222222-2222-4222-8222-222222222222')
    settlePaneStartOwner('other:22222222-2222-4222-8222-222222222222', 'main')
    settlePaneStartOwner('other:22222222-2222-4222-8222-222222222222', 'window')
    expect(paneStartOwner('other:22222222-2222-4222-8222-222222222222')).toBe('main')
  })

  it('a deferred first-connect start connects as unowned, starts once, and claims its terminal as fresh', () => {
    askMainToStartPane(paneKey)
    const woken: string[] = []
    whenPaneStartOwnerSettles(paneKey, () => woken.push('connect'))
    startPaneAtFirstConnect(paneKey)
    // The waiting connect runs as a restored pane's does: no owner, so it attaches and asks main.
    expect(woken).toEqual(['connect'])
    expect(paneStartOwner(paneKey)).toBeUndefined()
    expect(takePaneStartAtFirstConnect(paneKey)).toBe(true)
    expect(takePaneStartAtFirstConnect(paneKey)).toBe(false)
    // Main's start landed: the attach counts it as this window's fresh start, once.
    notePaneStartedByMainForWindow(paneKey)
    expect(claimFreshPaneStart(paneKey)).toBe(true)
    expect(claimFreshPaneStart(paneKey)).toBe(false)
  })
})
