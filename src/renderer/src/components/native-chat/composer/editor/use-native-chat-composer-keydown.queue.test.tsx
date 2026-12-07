// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Composer({
  draft,
  steerHead,
  send
}: {
  draft: string
  steerHead: () => boolean
  send: () => void
}): React.JSX.Element {
  const onKeyDown = useNativeChatComposerKeyDown({
    autocomplete: { mode: 'none' },
    mentionFiles: { files: [], loading: false, failed: false },
    completeMention: () => {},
    activeSuggestion: 0,
    draft,
    isComposing: () => false,
    completePickerItem: () => {},
    dispatchPickerCommand: () => {},
    dismissPicker: () => {},
    interrupt: undefined,
    send,
    steerHead,
    setActiveSuggestion: () => {},
    setDraft: () => {},
    setCaret: () => {}
  })
  return <textarea aria-label="Message" onKeyDown={onKeyDown} />
}

function pressEnter(init: KeyboardEventInit = {}): void {
  act(() => {
    screen
      .getByRole('textbox', { name: 'Message' })
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true, ...init })
      )
  })
}

it('sends the queued head when Enter is pressed in an empty composer', () => {
  const steerHead = vi.fn(() => true)
  const send = vi.fn()
  render(<Composer draft="" steerHead={steerHead} send={send} />)

  pressEnter()

  expect(steerHead).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

it('keeps a typed draft on the normal send path', () => {
  const steerHead = vi.fn(() => true)
  const send = vi.fn()
  render(<Composer draft="Continue" steerHead={steerHead} send={send} />)

  pressEnter()

  expect(send).toHaveBeenCalledTimes(1)
  expect(steerHead).not.toHaveBeenCalled()
})

it('does not dispatch more queued cards while Enter is held', () => {
  const steerHead = vi.fn(() => true)
  const send = vi.fn()
  render(<Composer draft="" steerHead={steerHead} send={send} />)

  pressEnter({ repeat: true })

  expect(steerHead).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
})

it('leaves modified Enter on its existing paths', () => {
  const steerHead = vi.fn(() => true)
  const send = vi.fn()
  render(<Composer draft="" steerHead={steerHead} send={send} />)

  pressEnter({ altKey: true })

  expect(steerHead).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
})
