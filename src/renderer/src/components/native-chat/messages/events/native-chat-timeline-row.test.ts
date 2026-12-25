import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_TIMELINE_RIGHT_REVEAL_CLASS,
  nativeChatTimelineChevronStateClass,
  nativeChatTimelineRevealClass
} from './native-chat-timeline-row'

describe('native-chat-timeline-row open/closed visibility helpers', () => {
  it('hides closed chevrons behind hover/focus reveal and keeps open or always-visible chevrons shown', () => {
    expect(nativeChatTimelineRevealClass(false)).toBe(NATIVE_CHAT_TIMELINE_RIGHT_REVEAL_CLASS)
    expect(nativeChatTimelineRevealClass(true)).toBe('')
    expect(nativeChatTimelineRevealClass(false, false)).toBe('')

    const closed = nativeChatTimelineChevronStateClass(false)
    expect(closed).toContain('can-hover:opacity-0')
    expect(closed).toContain('group-hover/timeline-row:opacity-100')
    expect(closed).toContain('group-focus-visible/timeline-row:opacity-100')
    expect(closed).toContain('group-has-[:focus-visible]/timeline-row:opacity-100')
    expect(closed).not.toContain('rotate-90')

    const open = nativeChatTimelineChevronStateClass(true)
    expect(open).toBe('rotate-90')
    expect(open).not.toContain('can-hover:opacity-0')

    expect(nativeChatTimelineChevronStateClass(false, false)).toBe('')
    expect(nativeChatTimelineChevronStateClass(true, false)).toBe('rotate-90')
  })
})
