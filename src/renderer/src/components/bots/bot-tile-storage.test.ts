import { describe, expect, it } from 'vitest'
import { decodeBotTileState, loadBotTileState, saveBotTileState } from './bot-tile-storage'
import type { BotTileWindowState } from '../../../../shared/bots/bot-tile-layout'

const layout: BotTileWindowState = {
  root: {
    type: 'split',
    direction: 'vertical',
    ratio: 0.7,
    first: { type: 'leaf', paneId: 'a', botId: 'one', hostId: 'local' },
    second: { type: 'leaf', paneId: 'b', botId: 'two', hostId: 'runtime:server' }
  },
  focusedPaneId: 'b'
}

describe('bot tile storage', () => {
  it('round trips independent window layouts and preserves focus and ratios', () => {
    const entries = new Map<string, string>()
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value)
      }
    }
    saveBotTileState(storage, 'first', layout)
    saveBotTileState(storage, 'second', { root: null, focusedPaneId: null })
    expect(loadBotTileState(storage, 'first')).toEqual(layout)
    expect(loadBotTileState(storage, 'second')).toEqual({ root: null, focusedPaneId: null })
  })
  it('rejects malformed layouts without throwing and repairs duplicate identities', () => {
    expect(decodeBotTileState('{')).toBeNull()
    expect(
      decodeBotTileState(JSON.stringify({ ...layout, root: { ...layout.root, ratio: 1 } }))
    ).toBeNull()
    expect(
      decodeBotTileState(
        JSON.stringify({
          root: { type: 'leaf', hostId: 'invalid', paneId: 'a', botId: 'x' },
          focusedPaneId: 'a'
        })
      )
    ).toBeNull()
    expect(
      decodeBotTileState(
        JSON.stringify({
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', hostId: 'local', paneId: 'a', botId: 'x' },
            second: { type: 'leaf', hostId: 'local', paneId: 'b', botId: 'x' }
          },
          focusedPaneId: 'b'
        })
      )
    ).toEqual({
      root: { type: 'leaf', hostId: 'local', paneId: 'a', botId: 'x' },
      focusedPaneId: 'a'
    })
    expect(
      loadBotTileState(
        {
          getItem: () => {
            throw new Error('unavailable')
          }
        },
        'first'
      )
    ).toBeNull()
  })
})
