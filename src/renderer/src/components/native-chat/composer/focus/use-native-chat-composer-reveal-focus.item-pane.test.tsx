// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { requestNativeChatComposerFocus } from './native-chat-composer-focus-intent'
import { useNativeChatComposerRevealFocus } from './use-native-chat-composer-reveal-focus'

const frames: (() => void)[] = []
const runFrames = (): void => {
  while (frames.length > 0) {
    frames.shift()?.()
  }
}

/** Chat A's pane beside an open item: its composer readies when `ready` turns true. */
function ChatBesideItem({ ready }: { ready: boolean }): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const draftRef = useRef<HTMLTextAreaElement | null>(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook calls only focus and acceptsText.
  const composerRef = useRef({
    focus: () => {
      draftRef.current?.focus()
      return true
    },
    acceptsText: () => true,
    contains: (node: Node | null) => draftRef.current?.contains(node) === true
  } as unknown as NativeChatComposerHandle)
  useNativeChatComposerRevealFocus({
    tabId: 'tab-a',
    rootRef,
    composerRef,
    isVisible: true,
    isFocusedGroup: true,
    composerReady: ready,
    scheduleFrame: (frame) => frames.push(frame)
  })
  return (
    <>
      <div ref={rootRef} data-native-chat-root="true">
        <textarea ref={draftRef} aria-label="draft" defaultValue="half-written reply" />
      </div>
      <div data-bot-item-pane="" tabIndex={-1} aria-label="item" />
    </>
  )
}

afterEach(() => {
  cleanup()
  frames.length = 0
  vi.useRealTimers()
})

it('a chat revealed beside a focused item pane never takes its keys, however late it readies', () => {
  vi.useFakeTimers()
  const view = render(<ChatBesideItem ready={false} />)
  const pane = view.getByLabelText('item')
  pane.focus()
  vi.advanceTimersByTime(1500)
  view.rerender(<ChatBesideItem ready />)
  runFrames()
  expect(document.activeElement).toBe(pane)
  expect(view.getByLabelText('draft')).toHaveProperty('value', 'half-written reply')
})

it('an explicit activation of the chat still takes focus from the pane', () => {
  const view = render(<ChatBesideItem ready />)
  const pane = view.getByLabelText('item')
  pane.focus()
  runFrames()
  requestNativeChatComposerFocus('tab-a')
  runFrames()
  expect(document.activeElement).toBe(view.getByLabelText('draft'))
})
