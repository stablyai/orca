// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BotTileSurface } from './BotTileSurface'
import { openBotTile, resizeBotTile, setBotTileSize, useBotTileState } from './bot-tile-state'

vi.mock('@/store/actions', () => ({
  appStoreActions: { setActiveWorktree: () => true, recordFeatureInteraction: () => {} }
}))
vi.mock('@/lib/workspace/ownership/window-ownership-index', () => ({
  useWindowOwnershipIndex: () => ({}),
  getWorkspaceMarkerWindowKey: () => null
}))
vi.mock('@/lib/bot-host-views', () => ({ useBotHostDown: () => null }))
vi.mock('./BotHomeChat', () => ({ BotHomeChat: () => null }))
vi.mock('./BotAvatar', () => ({ BotAvatar: () => null }))
vi.mock('./use-bot-worker-statuses', () => ({ useLiveWorkspaceStatuses: () => new Map() }))

// SAFETY: only identity fields are read by this surface and the mocked avatar and home components.
const bots = ['a', 'b', 'c'].map(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mocks only read the listed identity fields.
  (id) => ({ id, name: id, hostId: 'local', folderWorkspaceId: id }) as unknown as Bot
)
function Fixture(): React.JSX.Element | null {
  const state = useBotTileState()
  return state.root ? (
    <BotTileSurface root={state.root} bots={bots} focusedPaneId={state.focusedPaneId} />
  ) : null
}

it('keeps nested tiles anchored, resized and focused independently', () => {
  setBotTileSize(null, 1600, 900)
  const view = render(<Fixture />)
  act(() => openBotTile(bots[0]!, bots[1]!, 'horizontal'))
  const first = [...view.container.querySelectorAll('[data-bot-tile-pane]')]
  expect(first).toHaveLength(2)
  const firstId = first[0]!.getAttribute('data-bot-tile-pane')!
  const secondId = first[1]!.getAttribute('data-bot-tile-pane')!
  expect(view.container.querySelector(`[data-bot-tile-chat-anchor="${firstId}"]`)).not.toBeNull()
  expect(view.container.querySelector(`[data-bot-tile-chat-anchor="${secondId}"]`)).not.toBeNull()
  act(() => {
    setBotTileSize(secondId, 800, 900)
    openBotTile(bots[1]!, bots[2]!, 'vertical')
  })
  expect(view.container.querySelectorAll('[data-bot-tile-pane]')).toHaveLength(3)
  act(() => resizeBotTile([], 0.7))
  expect(first[0]!.parentElement?.style.flexGrow).toBe('0.7')
  fireEvent.pointerDown(first[0]!)
  expect(first[0]!.getAttribute('data-focused')).toBe('true')
  expect(screen.getByText('c')).toBeTruthy()
})
