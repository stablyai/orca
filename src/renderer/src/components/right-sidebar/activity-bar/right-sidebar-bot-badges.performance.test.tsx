// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RightSidebarBotBadgeSource } from './right-sidebar-bot-badge-source-lazy'
import { useRightSidebarBotActivityItems } from './use-right-sidebar-bot-activity-items'

const local = { hostId: 'local', id: 'a' }
let bot = local
let needsYou = 2
const now = () => ({ needsYou, needs: needsYou ? [{ kind: 'connector' }] : [] })
const projections: number[][] = []

vi.mock('../../bots/use-bot-now', () => ({
  useBotNow: () => now(),
  readBotNow: () => now(),
  useBotNeedsYouCount: () => needsYou
}))
vi.mock('./use-right-sidebar-activity-items', () => ({
  useRightSidebarActivityBot: () => bot,
  useRightSidebarActivityItems: ({
    botBadges
  }: {
    botBadges?: { needsYou: number; connectorsNeedingOwner: number }
  }) => {
    projections.push([botBadges?.needsYou ?? 0, botBadges?.connectorsNeedingOwner ?? 0])
    return {}
  }
}))

function Sidebar() {
  return useRightSidebarBotActivityItems({ rightSidebarOpen: true }).botBadgeSource
}

// STA-30094: each layout-effect correction blocks paint and repeats the tab projection.
it('projects both counts once per warm visit, including a return after an inactive change', async () => {
  await RightSidebarBotBadgeSource.load()
  const view = render(<Sidebar />)
  needsYou = 3
  bot = { hostId: 'runtime:other', id: 'a' }
  view.rerender(<Sidebar />)
  needsYou = 0
  bot = local
  view.rerender(<Sidebar />)
  bot = { hostId: 'runtime:other', id: 'a' }
  view.rerender(<Sidebar />)
  view.unmount()
  expect(projections).toEqual([
    [2, 1],
    [3, 1],
    [0, 0],
    [0, 0]
  ])
})
