// @vitest-environment happy-dom
import { act } from 'react'
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  usePublishBotNeedsYou,
  usePublishedBotsNeedsYou
} from './bot-needs-you-published'

// The group's badge sums published counts; its publishers come and go (the panel unmounts on a
// plugin tab, the sidebar's own publishers stay). A reader must never see 0 while one publisher
// of the same bot is still mounted.
describe('published bot needs-you counts', () => {
  it('keeps the count while another publisher of the same bot stays mounted', () => {
    const bot = { hostId: 'runtime:test', id: 'bot-1' } as const
    const first = renderHook(() => usePublishBotNeedsYou(bot, 2))
    const second = renderHook(() => usePublishBotNeedsYou(bot, 2))
    const reader = renderHook(() => usePublishedBotsNeedsYou([bot]))
    expect(reader.result.current).toBe(2)

    // The panel's publisher unmounts (a plugin tab activates); the sidebar's stays.
    act(() => first.unmount())
    expect(reader.result.current).toBe(2)

    act(() => second.unmount())
    expect(reader.result.current).toBe(0)
  })

  it('sums counts across the members of the group', () => {
    const members = [
      { hostId: 'runtime:test', id: 'bot-1' },
      { hostId: 'runtime:test', id: 'bot-2' }
    ] as const
    const readers = members.map((member) => renderHook(() => usePublishBotNeedsYou(member, 1)))
    const group = renderHook(() => usePublishedBotsNeedsYou(members))
    expect(group.result.current).toBe(2)

    act(() => readers[0].unmount())
    expect(group.result.current).toBe(1)
  })
})
