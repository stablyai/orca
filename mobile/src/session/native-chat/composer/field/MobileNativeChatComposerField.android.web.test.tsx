// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

// ProseMirror reads the user agent once, when it loads.
vi.hoisted(() =>
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36'
  })
)
vi.mock('react-native', async () => ({
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  ...(await import('react-native-web')),
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField.web'

function input(editor: HTMLElement, inputType: string, text: string): void {
  editor.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true }))
  editor.firstChild!.textContent = text
  const range = document.createRange()
  range.selectNodeContents(editor.firstChild!)
  range.collapse(false)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
}

it('keeps every letter when an Android keyboard deletes and retypes the same word', async () => {
  vi.useFakeTimers()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onBlur = vi.fn()
  let draft = ''
  function Harness() {
    const [value, setValue] = useState('สามารถทำง')
    draft = value
    return (
      <MobileNativeChatComposerField
        value={value}
        skillToken={null}
        onChangeText={setValue}
        onBlur={onBlur}
      />
    )
  }
  act(() => root.render(<Harness />))
  const editor = host.querySelector<HTMLElement>('[contenteditable="true"]')!
  editor.focus()

  // Gboard Thai does this in one burst when it splits the run into words.
  await act(async () => {
    input(editor, 'deleteContentBackward', '')
    input(editor, 'insertText', 'สามารถทำง')
    await vi.advanceTimersByTimeAsync(100)
  })
  expect([editor.textContent, draft, onBlur.mock.calls.length]).toEqual([
    'สามารถทำง',
    'สามารถทำง',
    0
  ])

  await act(async () => {
    input(editor, 'deleteContentBackward', 'สามารถทำ')
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(draft).toBe('สามารถทำ')
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
