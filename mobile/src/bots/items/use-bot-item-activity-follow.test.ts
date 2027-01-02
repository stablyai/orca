import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useBotItemActivityFollow } from './use-bot-item-activity-follow'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles },
  View: 'View'
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'View' },
  cubicBezier: () => ''
}))

it('notifies onAtEnd on iOS only when content size lands within tail slop', () => {
  const onAtEnd = vi.fn()
  let follow!: ReturnType<typeof useBotItemActivityFollow>
  function Probe() {
    follow = useBotItemActivityFollow({
      scopeKey: 'item:1',
      hasItems: true,
      fromTop: true,
      onAtEnd
    })
    return null
  }
  let view!: ReturnType<typeof create>
  act(() => {
    view = create(createElement(Probe))
  })
  act(() => follow.onLayout({ nativeEvent: { layout: { height: 700 } } }))
  act(() => follow.onContentSizeChange(400, 900))
  expect(onAtEnd).toHaveBeenCalledTimes(0)
  act(() => follow.onContentSizeChange(400, 750))
  expect(onAtEnd).toHaveBeenCalledTimes(1)
  act(() => view.unmount())
})
