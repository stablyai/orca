// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import {
  closeBotTile,
  focusBotTile,
  openBotTile,
  setBotTileSize,
  reconcileBotTiles,
  resizeBotTile,
  restoreBotTiles,
  useBotTileState
} from './bot-tile-state'
import { loadBotTileState, saveBotTileState } from './bot-tile-storage'

vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  currentWindowKey: () => 'test-window'
}))
const mocks = vi.hoisted(() => ({
  setActive: vi.fn((_workspaceId: string, _hostId?: string): boolean => true),
  elsewhere: vi.fn((_workspaceId: string, _hostId?: string): string | null => null)
}))
vi.mock('@/store/actions', () => ({ appStoreActions: { setActiveWorktree: mocks.setActive } }))
vi.mock('@/lib/workspace/ownership/window-ownership-index', () => ({
  getWorkspaceMarkerWindowKey: mocks.elsewhere
}))

// SAFETY: the tile state reads only these identity fields.
const bots = ['a', 'b', 'c', 'd'].map(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mocks only read the listed identity fields.
  (id) => ({ id, hostId: 'local', folderWorkspaceId: id }) as unknown as Bot
)

it('persists splits and focus, then removes a pane without removing its bot', () => {
  localStorage.clear()
  const saved = {
    root: {
      type: 'split' as const,
      direction: 'horizontal' as const,
      ratio: 0.5,
      first: { type: 'leaf' as const, paneId: 'pane-a', botId: 'a', hostId: 'local' as const },
      second: { type: 'leaf' as const, paneId: 'pane-b', botId: 'b', hostId: 'local' as const }
    },
    focusedPaneId: 'pane-b'
  }
  saveBotTileState(localStorage, 'test-window', saved)
  const hook = renderHook(() => useBotTileState())
  act(() => restoreBotTiles())
  expect(hook.result.current).toEqual(saved)
  const [first, second] = botTileLeaves(hook.result.current.root)
  expect(hook.result.current.focusedPaneId).toBe(second!.paneId)
  act(() => {
    setBotTileSize(second!.paneId, 1000, 800)
    openBotTile(bots[2]!, bots[3]!, 'horizontal')
  })
  const added = botTileLeaves(hook.result.current.root)
  expect(added.map((leaf) => leaf.botId)).toEqual(['a', 'b', 'd'])
  expect(hook.result.current.root).toMatchObject({ first: first, second: { first: second } })
  const beforeRefusedOpen = hook.result.current
  mocks.setActive.mockReturnValue(false)
  setBotTileSize(added[2]!.paneId, 1000, 800)
  act(() => openBotTile(bots[3]!, bots[2]!, 'vertical'))
  expect(hook.result.current).toBe(beforeRefusedOpen)
  mocks.elsewhere.mockImplementation((workspaceId: string) =>
    workspaceId === 'folder:b' ? 'other-window' : null
  )
  const callsBeforeGatedOpen = mocks.setActive.mock.calls.length
  act(() => openBotTile(bots[3]!, bots[1]!, 'horizontal'))
  expect(mocks.setActive.mock.calls.length).toBe(callsBeforeGatedOpen)
  act(() => closeBotTile(added[2]!.paneId, bots))
  expect(mocks.setActive).toHaveBeenCalledWith('folder:a', 'local')
  expect(botTileLeaves(hook.result.current.root).map((leaf) => leaf.botId)).toEqual(['a', 'b'])
  expect(hook.result.current.focusedPaneId).toBe(first!.paneId)
  act(() => focusBotTile(first!.paneId))
  act(() => closeBotTile(first!.paneId, bots))
  expect(hook.result.current).toEqual({ root: second, focusedPaneId: second!.paneId })
  mocks.elsewhere.mockReturnValue(null)
  mocks.setActive.mockReturnValue(true)
  setBotTileSize(null, 1000, 800)
  act(() => openBotTile(bots[1]!, bots[0]!, 'horizontal'))
  act(() => resizeBotTile([], 0.7))
  expect(loadBotTileState(localStorage, 'test-window')).toEqual(hook.result.current)
  const remaining = botTileLeaves(hook.result.current.root)
  act(() => closeBotTile(remaining[1]!.paneId, bots))
  expect(hook.result.current).toEqual({ root: remaining[0], focusedPaneId: remaining[0]!.paneId })
  expect(bots.map((bot) => bot.id)).toEqual(['a', 'b', 'c', 'd'])
  act(() => reconcileBotTiles(() => false))
  expect(loadBotTileState(localStorage, 'test-window')).toEqual({ root: null, focusedPaneId: null })
})
