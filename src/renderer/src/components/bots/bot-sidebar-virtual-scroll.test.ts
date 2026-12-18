import { expect, it } from 'vitest'
import {
  getBotSidebarIndexById,
  getBotSidebarVirtualIndexes,
  openMemberIds
} from './bot-sidebar-virtual-scroll'

it('keeps the held preview mounted beyond overscan without mounting the intervening rows', () => {
  expect(
    getBotSidebarVirtualIndexes(
      { startIndex: 3, endIndex: 5, overscan: 1, count: 24 },
      new Map([['local/bot-16', 15]]),
      { draggingId: null, focusedId: null, previewId: 'local/bot-16' }
    )
  ).toEqual([2, 3, 4, 5, 6, 15])
})

it('pins the first open group containing a distant preview and ignores folded members', () => {
  const member = { kind: 'bot' as const, id: 'local/scout', bot: {}, home: {} }
  const groups = Array.from({ length: 24 }, (_, index) => ({
    kind: 'group' as const,
    id: `local/group-${index}`,
    group: {},
    home: {},
    open: index === 15 || index === 20,
    members: index === 1 ? [member, { ...member, id: 'local/hidden' }] : [member]
  }))
  const indexById = getBotSidebarIndexById(groups, openMemberIds)
  expect(indexById.has('local/hidden')).toBe(false)
  expect(
    getBotSidebarVirtualIndexes(
      { startIndex: 3, endIndex: 5, overscan: 1, count: groups.length },
      indexById,
      { draggingId: null, focusedId: null, previewId: 'local/scout' }
    )
  ).toEqual([2, 3, 4, 5, 6, 15])
})
