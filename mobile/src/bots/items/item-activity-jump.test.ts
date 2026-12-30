import { expect, it } from 'vitest'
import { itemActivityJump } from './item-activity-jump'

// Web and native both hide Scroll to latest without moving when an item has a long description
// and no events: the shared follower scrolls only for activity. The page has to scroll itself,
// and claim that scroll so web does not read it as the reader leaving the end.
it('scrolls an item page that has no activity events', () => {
  expect(
    itemActivityJump({ hasActivity: false, offset: 0, contentHeight: 4000, viewHeight: 700 })
  ).toEqual({ kind: 'page', claim: { target: 3300 } })
  expect(
    itemActivityJump({ hasActivity: true, offset: 0, contentHeight: 4000, viewHeight: 700 })
  ).toEqual({ kind: 'follower' })
  expect(
    itemActivityJump({ hasActivity: false, offset: 3300, contentHeight: 4000, viewHeight: 700 })
  ).toEqual({ kind: 'page', claim: null })
})
