import { describe, expect, it } from 'vitest'
import type { MobileSessionTab } from './mobile-session-tabs'
import { notificationPaneTab } from './notification-pane-tab'

const movedLeaf = '43dd867b-496a-4cc4-ab87-7f556c89f910'
const stayingLeaf = '9b2f1c3e-7a4d-4e8f-a1b2-c3d4e5f60718'

describe('notificationPaneTab', () => {
  it('resolves a notification to the same terminal leaf after it moves to another tab', () => {
    const tabs: MobileSessionTab[] = [
      {
        id: `A::${stayingLeaf}`,
        type: 'terminal',
        terminal: null,
        title: 'A',
        isActive: true,
        parentTabId: 'A',
        leafId: stayingLeaf
      },
      {
        id: `B::${movedLeaf}`,
        type: 'terminal',
        terminal: null,
        title: 'B',
        isActive: false,
        parentTabId: 'B',
        leafId: movedLeaf
      }
    ]
    expect(notificationPaneTab(tabs, `A:${movedLeaf}`)?.id).toBe(
      'B::43dd867b-496a-4cc4-ab87-7f556c89f910'
    )
  })
})
