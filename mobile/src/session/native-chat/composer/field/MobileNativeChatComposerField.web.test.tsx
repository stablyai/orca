// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => {
  const rnw: Record<string, unknown> =
    // @ts-expect-error TS7016: react-native-web ships no type declarations.
    await import('react-native-web')
  return {
    ...rnw,
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 390, height: 844 })
  }
})
vi.mock('../../../../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'light',
  useMobileColors: () => ({
    textPrimary: '#111',
    textMuted: '#666',
    skillToken: '#00f',
    skillTokenSurface: '#eef',
    accentBlue: '#06f',
    surfaceMuted: '#eee',
    border: '#ccc'
  })
}))
vi.mock('./MobileNativeChatComposerAllocation', () => ({
  useMobileNativeChatComposerAllocation: () => null
}))
vi.mock('../../../../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => 0
}))

import { Keyboard } from 'react-native'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField.web'

const roots: Root[] = []
afterEach(() => {
  while (roots.length > 0) {
    act(() => roots.pop()?.unmount())
  }
  document.body.replaceChildren()
})

function mount(opts: {
  initialValue?: string
  onKeyboardSubmit?: () => void
  onWebPaste?: (event: ClipboardEvent) => void
  onBlur?: () => void
}) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  let setVal!: (v: string) => void
  let setScope!: (s: string) => void
  function Harness() {
    const [value, setValue] = useState(opts.initialValue ?? '')
    const [scope, setScopeState] = useState('tab-a')
    setVal = setValue
    setScope = setScopeState
    return (
      <MobileNativeChatComposerField
        value={value}
        skillToken={null}
        draftScopeKey={scope}
        onChangeText={setValue}
        onKeyboardSubmit={opts.onKeyboardSubmit}
        onWebPaste={opts.onWebPaste}
        onBlur={opts.onBlur}
      />
    )
  }
  act(() => root.render(<Harness />))
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!
  return {
    editor,
    setValue: (v: string) => act(() => setVal(v)),
    setScope: (s: string) => act(() => setScope(s))
  }
}

function startComposition(editor: HTMLElement, text: string): void {
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  const update = new CompositionEvent('compositionupdate', { bubbles: true })
  Object.defineProperty(update, 'data', { value: text })
  editor.dispatchEvent(update)
}

describe('MobileNativeChatComposerField.web', () => {
  it('blurs contenteditable on Keyboard.dismiss()', () => {
    const onBlur = vi.fn()
    const { editor } = mount({ onBlur })
    editor.focus()
    expect(document.activeElement).toBe(editor)
    Keyboard.dismiss()
    expect(document.activeElement).not.toBe(editor)
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  it('handles capture-phase send chord during Hangul composition', () => {
    const onKeyboardSubmit = vi.fn()
    const { editor } = mount({ initialValue: '한', onKeyboardSubmit })
    editor.focus()
    startComposition(editor, '한')
    const chord = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      ctrlKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true
    })
    editor.dispatchEvent(chord)
    expect(chord.defaultPrevented).toBe(true)
    expect(onKeyboardSubmit).toHaveBeenCalledTimes(1)
  })

  it('applies external pick/clear immediately during active composition and keeps focus', () => {
    const onBlur = vi.fn()
    const { editor, setValue } = mount({ initialValue: '@nor', onBlur })
    editor.focus()
    startComposition(editor, '@nor')
    setValue('[Bot: Nora](bot:b2) ')
    expect(editor.querySelectorAll('[data-mobile-bot-mention="b2"]')).toHaveLength(1)
    expect(document.activeElement).toBe(editor)
    expect(onBlur).not.toHaveBeenCalled()

    startComposition(editor, 'hi')
    setValue('')
    expect(editor.textContent).toBe('')
    expect(document.activeElement).toBe(editor)
  })

  it('resets undo history when switching draftScopeKey between non-empty drafts', () => {
    const { editor, setValue, setScope } = mount({ initialValue: 'draft A' })
    editor.focus()
    setValue('draft A edited')
    const undoKey = () =>
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
    act(() => void editor.dispatchEvent(undoKey()))
    expect(editor.textContent).toBe('draft A')
    setValue('draft A edited')
    act(() => {
      setScope('tab-b')
      setValue('draft B')
    })
    expect(editor.textContent).toBe('draft B')
    act(() => void editor.dispatchEvent(undoKey()))
    expect(editor.textContent).toBe('draft B')
  })

  it('calls onWebPaste first even during active composition', () => {
    const onWebPaste = vi.fn((event: ClipboardEvent) => event.preventDefault())
    const { editor } = mount({ initialValue: 'hi', onWebPaste })
    editor.focus()
    startComposition(editor, 'に')
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    editor.dispatchEvent(paste)
    expect(onWebPaste).toHaveBeenCalledTimes(1)
    expect(paste.defaultPrevented).toBe(true)
  })
})
