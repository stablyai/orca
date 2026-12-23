import { describe, expect, it } from 'vitest'
import { createBulkCloseSheetActions } from './mobile-bulk-close-sheet-actions'
import type { MobileSessionTab } from './mobile-session-tabs'

function terminal(id: string, parentTabId: string, isPinned: boolean): MobileSessionTab {
  return { type: 'terminal', id, title: id, isActive: false, terminal: id, parentTabId, isPinned }
}

describe('createBulkCloseSheetActions', () => {
  it('skips a split pinned while an earlier bulk close is pending', async () => {
    const initial = [
      terminal('A', 'A', false),
      terminal('B', 'B', false),
      terminal('C::left', 'C', false),
      terminal('C::right', 'C', false),
      terminal('D', 'D', false)
    ]
    const sessionTabsRef = { current: initial }
    let releaseB: () => void = () => {}
    const bPending = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    let bStarted: () => void = () => {}
    const bStartedSignal = new Promise<void>((resolve) => {
      bStarted = resolve
    })
    let finish: () => void = () => {}
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })

    const actions = createBulkCloseSheetActions({
      sessionTabsRef,
      markdownDocsRef: { current: new Map() },
      activeSessionTabIdRef: { current: 'A' },
      switchSessionTab: () => {},
      confirmBulkClose: async () => true,
      closeSessionTab: async (tab) => {
        if (tab.id === 'B') {
          bStarted()
          await bPending
        }
        sessionTabsRef.current = sessionTabsRef.current.filter(
          (candidate) => candidate.id !== tab.id
        )
        if (tab.id === 'D') {
          finish()
        }
      }
    })('A')

    actions[0].onPress()
    await bStartedSignal
    sessionTabsRef.current = sessionTabsRef.current.map((tab) =>
      tab.type === 'terminal' && tab.parentTabId === 'C' ? { ...tab, isPinned: true } : tab
    )
    releaseB()
    await finished

    expect(sessionTabsRef.current.map((tab) => tab.id)).toEqual(['A', 'C::left', 'C::right'])
  })
})
