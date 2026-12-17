// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

let occlusion = 0
vi.mock('react-native', async () => ({
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  ...(await import('react-native-web')),
  Platform: { OS: 'web' },
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
vi.mock('../../../../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'light',
  useMobileColors: () => new Proxy({}, { get: () => '#111' })
}))
vi.mock('./MobileNativeChatComposerAllocation', () => ({
  useMobileNativeChatComposerAllocation: () => null
}))
vi.mock('../../../../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => occlusion
}))
import { Keyboard } from 'react-native'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField.web'

const roots: Root[] = []
afterEach(() => {
  occlusion = 0
  while (roots.length > 0) {
    act(() => roots.pop()?.unmount())
  }
  document.body.replaceChildren()
})

function mount(opts: {
  initialValue?: string
  onKeyboardSubmit?: (
    value: string,
    setValue: (v: string) => void,
    afterDraftInHold?: boolean
  ) => boolean | void
  onWebPaste?: (event: ClipboardEvent) => void
  onBlur?: () => void
  rewrite?: (next: string) => { value: string; caret: number } | null
}) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  let [setVal, setScope, bump] = [(_v: string) => {}, (_s: string) => {}, () => {}]
  function Harness() {
    const [value, setValue] = useState(opts.initialValue ?? '')
    const [scope, setScopeState] = useState('tab-a')
    const [selection, setSelection] = useState<{ start: number; end: number } | undefined>()
    const [, setTick] = useState(0)
    ;[setVal, setScope, bump] = [setValue, setScopeState, () => setTick((n) => n + 1)]
    return (
      <MobileNativeChatComposerField
        value={value}
        selection={selection}
        skillToken={null}
        draftScopeKey={scope}
        onChangeText={(next) => {
          const r = opts.rewrite?.(next)
          setValue(r ? r.value : next)
          if (r) {
            setSelection({ start: r.caret, end: r.caret })
          }
        }}
        onSelectionChange={() => setSelection(undefined)}
        onKeyboardSubmit={
          opts.onKeyboardSubmit &&
          ((afterDraftInHold?: boolean) =>
            opts.onKeyboardSubmit?.(value, setValue, afterDraftInHold))
        }
        onWebPaste={opts.onWebPaste}
        onBlur={opts.onBlur}
      />
    )
  }
  act(() => root.render(<Harness />))
  return {
    editor: host.querySelector<HTMLElement>('[contenteditable="true"]')!,
    setValue: (v: string, s?: string) =>
      act(() => {
        if (s !== undefined) {
          setScope(s)
        }
        setVal(v)
      }),
    rerender: () => act(() => bump())
  }
}

function startComp(editor: HTMLElement, text: string): void {
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  const ev = new CompositionEvent('compositionupdate', { bubbles: true })
  Object.defineProperty(ev, 'data', { value: text })
  editor.dispatchEvent(ev)
}

function setCaret(node: Node, offset: number): void {
  const r = document.createRange()
  r.setStart(node, offset)
  r.collapse(true)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(r)
}

describe('MobileNativeChatComposerField.web', () => {
  it('handles dismiss, Hangul submit flush, paste, composing sync, pending caret, resize reveal, and undo reset', () => {
    const onBlur = vi.fn()
    const onWebPaste = vi.fn((e: ClipboardEvent) => e.preventDefault())
    const submitted: string[] = []
    const { editor, setValue, rerender } = mount({
      initialValue: 'abc',
      onBlur,
      onWebPaste,
      rewrite: (next) => (next === '/grill-m /x' ? { value: '/x', caret: 0 } : null),
      onKeyboardSubmit: (current, clear) => (submitted.push(current), clear(''))
    })
    editor.focus()
    startComp(editor, 'に')
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    editor.dispatchEvent(paste)
    expect([onWebPaste.mock.calls.length, paste.defaultPrevented]).toEqual([1, true])

    startComp(editor, '한')
    editor.firstChild!.textContent = 'abc한'
    const chord = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      ctrlKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true
    })
    act(() => void editor.dispatchEvent(chord))
    expect([chord.defaultPrevented, submitted, editor.textContent]).toEqual([true, ['abc한'], ''])

    startComp(editor, '@nor')
    setValue('[Bot: Nora](bot:b2) ')
    expect(editor.querySelectorAll('[data-mobile-bot-mention="b2"] [role="img"]')).toHaveLength(1)
    expect([document.activeElement === editor, onBlur.mock.calls.length]).toEqual([true, 0])
    startComp(editor, 'hi')
    setValue('')
    expect([editor.textContent, document.activeElement === editor]).toEqual(['', true])

    setValue('/grill-me /x')
    setCaret(editor.firstChild!.firstChild!, 9)
    act(() => {
      editor.firstChild!.textContent = '/grill-m /x'
      setCaret(editor.firstChild!.firstChild!, 8)
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
    })
    expect([editor.textContent, document.getSelection()!.anchorOffset]).toEqual(['/x', 0])

    const rect = new DOMRect(0, 260, 2, 20)
    const rects: DOMRectList = {
      length: 1,
      0: rect,
      item: (i) => (i === 0 ? rect : null),
      [Symbol.iterator]: () => [rect][Symbol.iterator]()
    }
    vi.spyOn(editor, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 300, Number.parseInt(editor.style.maxHeight, 10) || 295)
    )
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue(rects)
    occlusion = 450
    rerender()
    expect(editor.scrollTop).toBeGreaterThan(0)

    const undo = () =>
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
    setValue('draft A')
    setValue('draft A edited')
    act(() => void editor.dispatchEvent(undo()))
    expect(editor.textContent).toBe('draft A')
    setValue('draft A edited')
    setValue('draft B', 'tab-b')
    act(() => void editor.dispatchEvent(undo()))
    expect(editor.textContent).toBe('draft B')

    Keyboard.dismiss()
    expect([document.activeElement === editor, onBlur.mock.calls.length]).toEqual([false, 1])
  })

  it('latches afterDraftInHold after submitting a draft until a fresh primary modifier press', () => {
    const calls: Array<{ value: string; afterDraftInHold: boolean | undefined }> = []
    const { editor } = mount({
      initialValue: 'queued draft',
      onKeyboardSubmit: (current, clear, afterDraftInHold) => {
        calls.push({ value: current, afterDraftInHold })
        if (current.trim() !== '') {
          clear('')
          return true
        }
        return false
      }
    })
    const modKey = primaryModifierKey()
    const modFlag = modKey === 'Meta' ? { metaKey: true } : { ctrlKey: true }
    const press = (init: KeyboardEventInit) =>
      act(() => {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
        )
      })

    press({ key: 'Enter', ...modFlag })
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey, ...modFlag, repeat: true })
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey, ...modFlag, repeat: false })
    press({ key: 'Enter', ...modFlag })
    press({ key: 'Enter', ...modFlag, repeat: true })

    expect(calls).toEqual([
      { value: 'queued draft', afterDraftInHold: false },
      { value: '', afterDraftInHold: true },
      { value: '', afterDraftInHold: true },
      { value: '', afterDraftInHold: false }
    ])
  })

  it('latches afterDraftInHold for an attachment-only draft until a fresh primary modifier press', () => {
    let attachmentCount = 1
    const actions: string[] = []
    const { editor } = mount({
      initialValue: '',
      onKeyboardSubmit: (current, _clear, afterDraftInHold) => {
        if (current.trim() !== '' || attachmentCount > 0) {
          actions.push('queue-attachment')
          attachmentCount = 0
          return true
        }
        if (!afterDraftInHold) {
          actions.push('steer-head')
        }
        return false
      }
    })
    const modKey = primaryModifierKey()
    const modFlag = modKey === 'Meta' ? { metaKey: true } : { ctrlKey: true }
    const press = (init: KeyboardEventInit) =>
      act(() => {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
        )
      })

    press({ key: 'Enter', ...modFlag })
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey, ...modFlag, repeat: true })
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey, ...modFlag, repeat: false })
    press({ key: 'Enter', ...modFlag })

    expect(actions).toEqual(['queue-attachment', 'steer-head'])
  })
})
