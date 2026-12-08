import { expect, it } from 'vitest'
import { matchNativeChatPageShortcut } from './native-chat-page-shortcut'
import {
  readerGestureLeavesEnd,
  readerPageScrollTarget
} from '../../viewport/scroll/native-chat-autoscroll'

it.each(['darwin', 'linux', 'win32'] as const)(
  'keeps draft editing keys while matching and rebinding transcript page shortcuts on %s',
  (platform) => {
    const pageUp = { key: 'PageUp', code: 'PageUp', altKey: true }
    expect(matchNativeChatPageShortcut(pageUp, platform, {})).toBe('up')
    expect(
      matchNativeChatPageShortcut({ key: 'PageDown', code: 'PageDown', altKey: true }, platform, {})
    ).toBe('down')
    expect(matchNativeChatPageShortcut({ code: 'PageUp', key: 'PageUp' }, platform, {})).toBeNull()
    expect(matchNativeChatPageShortcut({ ...pageUp, shiftKey: true }, platform, {})).toBeNull()
    expect(matchNativeChatPageShortcut({ ...pageUp, isComposing: true }, platform, {})).toBeNull()
    expect(
      matchNativeChatPageShortcut(pageUp, platform, { 'worktree.navigateUp': ['Alt+PageUp'] })
    ).toBeNull()
    expect(
      matchNativeChatPageShortcut(pageUp, platform, { 'chat.scrollPageUp': ['Alt+U'] })
    ).toBeNull()
    expect(
      matchNativeChatPageShortcut(
        { key: 'PageUp', code: 'PageUp', ctrlKey: true, shiftKey: true },
        platform,
        { 'chat.scrollPageUp': ['Ctrl+Shift+PageUp'] }
      )
    ).toBe('up')
  }
)

it('moves one viewport per page within the transcript and leaves following when paging up from the tail', () => {
  const geometry = { scrollTop: 2500, scrollHeight: 3000, clientHeight: 500 }
  expect(readerPageScrollTarget(geometry, 'up')).toBe(2000)
  expect(readerGestureLeavesEnd({ kind: 'key', key: 'PageUp' }, geometry)).toBe(true)
  expect(readerPageScrollTarget(geometry, 'down')).toBe(2500)
  expect(readerPageScrollTarget({ ...geometry, scrollTop: 200 }, 'up')).toBe(0)
  expect(readerPageScrollTarget({ ...geometry, scrollTop: 2400 }, 'down')).toBe(2500)
})
