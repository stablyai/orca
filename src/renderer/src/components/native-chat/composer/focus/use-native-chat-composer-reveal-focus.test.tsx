// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { captureNativeChatComposerFocusIntent } from './native-chat-composer-focus-intent'
import { useNativeChatComposerRevealFocus } from './use-native-chat-composer-reveal-focus'

afterEach(cleanup)

function Composer({
  visible,
  scheduleFrame
}: {
  visible: boolean
  scheduleFrame: (callback: () => void) => void
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<NativeChatComposerHandle>({
    focus: () => {
      inputRef.current?.focus()
      return document.activeElement === inputRef.current
    },
    contains: (node) => inputRef.current?.contains(node) ?? false,
    acceptsText: () => true,
    insertAgentReferences: () => false,
    insertTypedText: () => false,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {}
  })
  useNativeChatComposerRevealFocus({
    tabId: 'test-composer-tab',
    rootRef,
    composerRef,
    composerReady: true,
    isFocusedGroup: true,
    isVisible: visible,
    scheduleFrame
  })
  return (
    <>
      <button type="button">Later control</button>
      <div ref={rootRef} hidden={!visible}>
        <input ref={inputRef} aria-label="Composer input" />
      </div>
    </>
  )
}

it('leaves later input focus alone when a delivered reclaim is canceled before its retry', () => {
  const frames: (() => void)[] = []
  const scheduleFrame = (callback: () => void): void => {
    frames.push(callback)
  }
  const surface = render(<Composer visible={false} scheduleFrame={scheduleFrame} />)
  const attempt = new AbortController()
  captureNativeChatComposerFocusIntent(attempt.signal).request('test-composer-tab')
  surface.rerender(<Composer visible scheduleFrame={scheduleFrame} />)
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer input' }))
  expect(frames.length).toBeGreaterThan(0)

  const later = screen.getByRole('button', { name: 'Later control' })
  later.focus()
  attempt.abort()
  act(() => {
    for (const frame of frames.splice(0)) {
      frame()
    }
  })
  expect(document.activeElement).toBe(later)
})
