import { expect, it } from 'vitest'
import { mobileSessionSwipeStops, type MobileSessionTabSummary } from './mobile-session-tab-rows'

const row = (id: string, parentTabId?: string): MobileSessionTabSummary => ({
  tab: { type: 'terminal', id, title: id, isActive: false, terminal: null, parentTabId },
  title: id,
  agentId: null,
  dotState: undefined,
  group: 'other',
  unread: false
})

it('wraps at both ends, steps a split once, and remembers only live splits', () => {
  const tabs = [row('a'), row('s1', 'split'), row('s2', 'split'), row('c')]
  const lastPane = new Map<string, string>()
  const stops = (rows: MobileSessionTabSummary[], activeId: string) => {
    const { previous, next } = mobileSessionSwipeStops(rows, activeId, lastPane)
    return [previous?.tab.id, next?.tab.id]
  }
  expect(stops(tabs, 'a')).toEqual(['c', 's1'])
  expect(stops(tabs, 'c')).toEqual(['s1', 'a'])
  expect(stops(tabs, 's2')).toEqual(['a', 'c'])
  expect(stops(tabs, 'a')).toEqual(['c', 's2'])
  expect(stops([row('a'), row('c')], 'a')).toEqual(['c', 'c'])
  expect(lastPane.size).toBe(0)
  expect(stops([row('a')], 'a')).toEqual([undefined, undefined])
})
