import { expect, it } from 'vitest'
import { sidebarActivityMark } from './sidebar-activity-mark'

it('uses the unread-blue dot only for Needs You and a distinct working mark for Working', () => {
  expect(sidebarActivityMark({ attention: 1, working: 3 })).toBe('attention')
  expect(sidebarActivityMark({ attention: 0, working: 3 })).toBe('working')
  expect(sidebarActivityMark({ attention: 0, working: 0 })).toBeNull()
})
