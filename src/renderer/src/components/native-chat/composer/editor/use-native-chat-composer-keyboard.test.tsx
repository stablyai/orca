// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useNativeChatComposerKeyboard } from './use-native-chat-composer-keyboard'

const { toggle } = vi.hoisted(() => ({ toggle: vi.fn() }))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => ({ 'chat.toggleCodexPlanMode': ['Shift+Tab'] })
}))
vi.mock('../controls/NativeChatComposerPlanChip', () => ({
  useNativeChatPlanMode: () => ({ canToggle: true, toggle })
}))

afterEach(() => {
  cleanup()
  toggle.mockClear()
})

function Composer({ onKeyDown }: { onKeyDown: React.KeyboardEventHandler<HTMLElement> }) {
  const [editor, setEditor] = useState<HTMLDivElement | null>(null)
  const { editorKeyDownCapture, inlinePlanKeyDownCapture } = useNativeChatComposerKeyboard({
    agent: 'codex',
    autocomplete: { mode: 'none' },
    disabled: false,
    imeEnterGesture: useImeEnterGestureOwnership(),
    onKeyDown,
    sessionOptionsSnapshot: [],
    sessionOptionsSurface: null,
    textareaRef: { current: null }
  })
  return (
    <div onKeyDownCapture={inlinePlanKeyDownCapture}>
      <div onKeyDownCapture={editorKeyDownCapture}>
        <div
          ref={setEditor}
          data-native-chat-prompt-editor="true"
          contentEditable
          suppressContentEditableWarning
        />
      </div>
      {editor && createPortal(<button type="button">File reference</button>, editor)}
      <button type="button">Outside editor</button>
    </div>
  )
}

it('captures the Plan chord from a portaled inline button without intercepting other keys or controls', () => {
  const onKeyDown = vi.fn()
  const view = render(<Composer onKeyDown={onKeyDown} />)
  const file = view.getByRole('button', { name: 'File reference' })
  file.focus()
  expect(fireEvent.keyDown(file, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(onKeyDown).not.toHaveBeenCalled()
  expect(fireEvent.keyDown(file, { key: 'Enter', code: 'Enter' })).toBe(true)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(onKeyDown).not.toHaveBeenCalled()
  const outside = view.getByRole('button', { name: 'Outside editor' })
  expect(fireEvent.keyDown(outside, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(true)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(onKeyDown).not.toHaveBeenCalled()
  const editor = view.container.querySelector('[data-native-chat-prompt-editor]')!
  expect(fireEvent.keyDown(editor, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(2)
})
