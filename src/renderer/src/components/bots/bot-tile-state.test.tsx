// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import {
  closeBotTile,
  reconcileBotTiles,
  resizeBotTile,
  restoreBotTiles,
  useBotTileState
} from './bot-tile-state'
import { loadBotTileState, saveBotTileState } from './bot-tile-storage'

vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  currentWindowKey: () => 'test-window'
}))
vi.mock('@/store/actions', () => ({ appStoreActions: { setActiveWorktree: () => true } }))

// SAFETY: the tile state reads only these identity fields.
const bots = ['a', 'b', 'c'].map(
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
  act(() => resizeBotTile([], 0.7))
  expect(loadBotTileState(localStorage, 'test-window')).toEqual(hook.result.current)
  act(() => closeBotTile(second!.paneId, bots))
  expect(hook.result.current).toEqual({ root: first, focusedPaneId: first!.paneId })
  expect(bots.map((bot) => bot.id)).toEqual(['a', 'b', 'c'])
  act(() => reconcileBotTiles((_, id) => id !== 'a'))
  expect(loadBotTileState(localStorage, 'test-window')).toEqual({ root: null, focusedPaneId: null })
})
