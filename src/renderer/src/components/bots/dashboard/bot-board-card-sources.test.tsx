// @vitest-environment happy-dom

import { act, render } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import type { BotBoardCard } from '../../../../../shared/bots/bot-board-snapshot'
import type { BotDashboardFact } from './use-bot-dashboard-facts'
import { useBotBoardSnapshot } from './bot-board-card-sources'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'

// The card hook stands in for the bot's live status; the collector under test is the real one.
let lane: BotBoardCard['lane'] = 'needsYou'
const listeners = new Set<() => void>()
vi.mock('./use-bot-board-card', () => ({
  useBotBoardCard: (fact: { key: string }) => {
    const current = useSyncExternalStore(
      (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      () => lane
    )
    return { key: fact.key, lane: current }
  }
}))

const FACTS: BotDashboardFact[] = [
  {
    key: 'local/pm',
    bot: makeTestBot({ id: 'pm' }),
    home: makeFolderWorkspace({ id: 'home-pm' }),
    lane: 'needsYou',
    unread: false,
    groupKeys: []
  }
]

function Board(): React.JSX.Element {
  const { snapshot, sources } = useBotBoardSnapshot(FACTS, [])
  return (
    <>
      {sources}
      <output>{snapshot.cards.map((card) => card.lane).join(',')}</output>
    </>
  )
}

it('carries a card change made after the first report to the board, with no reload', () => {
  const { container } = render(<Board />)
  expect(container.querySelector('output')?.textContent).toBe('needsYou')
  // The owner answers: the bot works, then its turn ends.
  for (const next of ['working', 'waiting'] as const) {
    act(() => {
      lane = next
      listeners.forEach((listener) => listener())
    })
    expect(container.querySelector('output')?.textContent).toBe(next)
  }
})
