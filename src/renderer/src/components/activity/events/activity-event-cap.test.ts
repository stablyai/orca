import { describe, expect, it } from 'vitest'
import type { ActivityEvent } from '../threads/activity-thread-types'
import { capActivityEventsWithHistory } from './activity-event-cap'

function head(pane: number, unread = false): ActivityEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cap reads only these fields.
  return {
    id: `e${pane}`,
    state: 'done',
    observedAt: 1000 - pane,
    unread,
    entry: { paneKey: `p${pane}` }
  } as ActivityEvent
}

describe('capActivityEventsWithHistory', () => {
  it('leaves read heads past the budget to the inbox, and keeps unread ones for everyone', () => {
    const events = Array.from({ length: 90 }, (_, pane) => head(pane, pane === 89))
    const capped = capActivityEventsWithHistory(events)
    const panes = (list: ActivityEvent[]) => list.map((event) => event.entry.paneKey)
    expect(capped.history).toHaveLength(81)
    expect(panes(capped.history)).toContain('p89')
    expect(panes(capped.readOverflow)).toEqual(
      Array.from({ length: 9 }, (_, index) => `p${80 + index}`)
    )
  })
})
