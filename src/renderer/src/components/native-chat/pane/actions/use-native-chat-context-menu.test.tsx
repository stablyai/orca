// @vitest-environment happy-dom

import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { expect, it, vi } from 'vitest'
import {
  emptyNativeChatContextMenuActions,
  useNativeChatContextMenu
} from './use-native-chat-context-menu'

it('cancels a menu press on the chat, not in a popover floating above it', () => {
  const ref = { current: null }
  const actions = { ...emptyNativeChatContextMenuActions, onPaste: vi.fn() }
  const { result } = renderHook(() =>
    useNativeChatContextMenu({ rootRef: ref, composerRef: ref, actions })
  )
  render(
    <div onPointerDownCapture={result.current.onPointerDownCapture}>
      reply
      {createPortal(<p>popover</p>, document.body)}
    </div>
  )
  expect(fireEvent.pointerDown(screen.getByText('reply'), { button: 2 })).toBe(false)
  expect(fireEvent.pointerDown(screen.getByText('popover'), { button: 2 })).toBe(true)
})
