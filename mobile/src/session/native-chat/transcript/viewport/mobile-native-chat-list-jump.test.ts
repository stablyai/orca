import { expect, it } from 'vitest'
import { createMobileNativeChatListJump } from './mobile-native-chat-list-jump'

it('confirms only the current row after pagination changes its index or a jump is cancelled', () => {
  const jump = createMobileNativeChatListJump()
  const landed: string[] = []
  const target = { rowKey: 'source', index: 2, complete: () => landed.push('source') }
  const row = { key: 'source', index: 2, isViewable: true }
  jump.visible([{ ...row, index: 0 }])
  expect(jump.needsScroll(target)).toBe(true)
  expect(jump.needsScroll(target)).toBe(false)
  jump.visible([
    { key: 'source', isViewable: true },
    { ...row, key: 'neighbor' },
    { ...row, isViewable: false }
  ])
  expect(landed).toEqual([])
  jump.visible([row])
  jump.visible([row])
  expect(landed).toEqual(['source'])
  expect(jump.needsScroll(target)).toBe(false)
  jump.visible([])
  jump.needsScroll(target)
  jump.cancel()
  jump.visible([row])
  expect(landed).toEqual(['source', 'source'])
})
