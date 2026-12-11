import { describe, expect, it } from 'vitest'
import {
  nativeChatRailTickCapacity,
  selectNativeChatRailTicks,
  type NativeChatRailItem
} from './native-chat-message-rail-items'

const itemsOf = (count: number): NativeChatRailItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    slotIndex: index,
    text: `prompt ${index + 1}`,
    hasImages: false,
    timestamp: null
  }))

describe('nativeChatRailTickCapacity', () => {
  it('keeps the drawn rail within 70% of the list pane above the 3-tick minimum', () => {
    for (let height = 48; height <= 1200; height += 1) {
      const ticks = nativeChatRailTickCapacity(height)
      expect(ticks * 11).toBeLessThanOrEqual(height * 0.7)
      expect(ticks).toBeLessThanOrEqual(20)
    }
    expect(nativeChatRailTickCapacity(0)).toBe(3)
    expect(nativeChatRailTickCapacity(140)).toBe(8)
    expect(nativeChatRailTickCapacity(900)).toBe(20)
  })
})

describe('selectNativeChatRailTicks in a 140px pane', () => {
  const maxTicks = nativeChatRailTickCapacity(140)

  it('draws nothing for an empty chat and every tick for a short one', () => {
    expect(selectNativeChatRailTicks({ items: [], maxTicks })).toEqual([])
    const one = itemsOf(1)
    expect(selectNativeChatRailTicks({ items: one, maxTicks })).toBe(one)
  })

  it('draws exactly capacity for 9..64 prompts with active, focused and previewed ticks kept', () => {
    for (let count = 9; count <= 64; count += 1) {
      const ticks = selectNativeChatRailTicks({
        items: itemsOf(count),
        keepIds: [`m${count - 3}`, 'm4', `m${count >> 1}`],
        maxTicks
      })
      expect(ticks).toHaveLength(maxTicks)
    }
  })

  it('samples 64 prompts to capacity, keeping both ends and the active, focused and previewed ticks', () => {
    const items = itemsOf(64)
    const ticks = selectNativeChatRailTicks({
      items,
      keepIds: ['m17', 'm31', 'm46'],
      maxTicks
    }).map((item) => item.id)
    expect(ticks).toHaveLength(maxTicks)
    expect(ticks[0]).toBe('m0')
    expect(ticks.at(-1)).toBe('m63')
    expect(ticks).toEqual(expect.arrayContaining(['m17', 'm31', 'm46']))
  })
})
