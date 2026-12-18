// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RightSidebarBotBadgeSource } from './right-sidebar-bot-badge-source-lazy'
import { useRightSidebarBotActivityItems } from './use-right-sidebar-bot-activity-items'

const local = { hostId: 'local', id: 'a' }
let bot = local
let needsYou = 1
const projections: number[] = []

vi.mock('../../bots/use-bot-now', () => ({
  useBotNow: () => ({ needs: [] }),
  useBotNeedsYouCount: () => needsYou
}))
vi.mock('./use-right-sidebar-activity-items', () => ({
  useRightSidebarActivityBot: () => bot,
  useRightSidebarActivityItems: ({ botBadges }: { botBadges?: { needsYou: number } }) => {
    projections.push(botBadges?.needsYou ?? 0)
    return {}
  }
}))

function Sidebar() {
  return useRightSidebarBotActivityItems({ rightSidebarOpen: true }).botBadgeSource
}

// #71760 introduced a blocking second tab projection even for empty bot switches.
it('projects empty badges once per switch without reviving a previous visit', async () => {
  await RightSidebarBotBadgeSource.load()
  const view = render(<Sidebar />)
  expect(projections.pop()).toBe(1)
  projections.length = 0
  needsYou = 0
  bot = { hostId: 'remote', id: 'a' }
  view.rerender(<Sidebar />)
  bot = local
  view.rerender(<Sidebar />)
  view.unmount()
  expect(projections).toEqual([0, 0])
})
