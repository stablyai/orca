import { expect, it } from 'vitest'
import { getBotSidebarVirtualIndexes } from './bot-sidebar-virtual-scroll'

it('keeps the held preview mounted beyond overscan without mounting the intervening rows', () => {
  expect(
    getBotSidebarVirtualIndexes(
      { startIndex: 3, endIndex: 5, overscan: 1, count: 24 },
      new Map([['local/bot-16', 15]]),
      { draggingId: null, focusedId: null, previewId: 'local/bot-16' }
    )
  ).toEqual([2, 3, 4, 5, 6, 15])
})
