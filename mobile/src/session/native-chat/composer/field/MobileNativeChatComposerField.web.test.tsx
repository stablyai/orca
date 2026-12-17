// @vitest-environment happy-dom
import { act, useRef, useState } from 'react'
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
import { Keyboard, View, type HostInstance } from 'react-native'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import type { NativeChatSteerChordHold } from '../../../../../../src/shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField.web'
import { useMobileNativeChatSteerChordPreview } from './use-mobile-native-chat-steer-chord-preview.web'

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
    hold: NativeChatSteerChordHold
  ) => void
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
    const groupRef = useRef<HostInstance>(null)
    const steerChord = useMobileNativeChatSteerChordPreview({
      root: groupRef,
      value,
      draftScopeKey: scope,
      attachmentCount: 0,
      structured: null,
      agent: null,
      snapshot: undefined,
      followUp: { action: 'steer', offersChoice: true },
      steerHead: { steers: () => true, run: () => true, interrupts: false, light: () => {} },
      pickerOpen: false,
      sendAlternate: () => {}
    })
    ;[setVal, setScope, bump] = [setValue, setScopeState, () => setTick((n) => n + 1)]
    return (
      <View ref={groupRef}>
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
            (() => opts.onKeyboardSubmit?.(value, setValue, steerChord.hold))
          }
          onWebPaste={opts.onWebPaste}
          onBlur={opts.onBlur}
        />
      </View>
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

  it('keeps the chord hold spent across a Samsung-Hangul mid-composition queue until the hold ends', () => {
    const onBlur = vi.fn()
    const actions: string[] = []
    const { editor } = mount({
      initialValue: 'abc',
      onBlur,
      onKeyboardSubmit: (current, clear, hold) => {
        if (current.trim() !== '') {
          hold.spend()
          actions.push(`queue:${current}`)
          clear('')
          return
        }
        if (!hold.spent()) {
          actions.push('steer-head')
        }
      }
    })
    const modKey = primaryModifierKey()
    const modFlag = modKey === 'Meta' ? { metaKey: true } : { ctrlKey: true }
    const press = (init: KeyboardEventInit, type: 'keydown' | 'keyup' = 'keydown') =>
      act(() => {
        editor.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
      })

    editor.focus()
    startComp(editor, '한')
    editor.firstChild!.textContent = 'abc한'

    // Mid-Hangul Mod+Enter queues the draft and runs endActiveComposition's synthetic blur/refocus.
    press({ key: modKey, ...modFlag })
    press({ key: 'Enter', keyCode: 13, ...modFlag, isComposing: true })
    expect([
      document.activeElement === editor,
      onBlur.mock.calls.length,
      editor.textContent
    ]).toEqual([true, 0, ''])

    // Another Enter in the same hold (even after a repeat modifier keydown) must not steer.
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey, ...modFlag, repeat: true })
    press({ key: 'Enter', ...modFlag })
    expect(actions).toEqual(['queue:abc한'])

    // Window blur ends the hold so the next empty Mod+Enter steers once, ignoring repeats.
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    press({ key: 'Enter', ...modFlag })
    press({ key: 'Enter', ...modFlag, repeat: true })
    expect(actions).toEqual(['queue:abc한', 'steer-head'])
  })

  it('keeps the chord hold spent for an attachment-only draft until keyup or a fresh press', () => {
    let attachmentCount = 1
    const actions: string[] = []
    const { editor } = mount({
      initialValue: '',
      onKeyboardSubmit: (current, _clear, hold) => {
        if (current.trim() !== '' || attachmentCount > 0) {
          hold.spend()
          actions.push('queue-attachment')
          attachmentCount = 0
          return
        }
        if (!hold.spent()) {
          actions.push('steer-head')
        }
      }
    })
    const modKey = primaryModifierKey()
    const modFlag = modKey === 'Meta' ? { metaKey: true } : { ctrlKey: true }
    const press = (init: KeyboardEventInit, type: 'keydown' | 'keyup' = 'keydown') =>
      act(() => {
        editor.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
      })

    press({ key: modKey, ...modFlag })
    press({ key: 'Enter', ...modFlag })
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey, ...modFlag, repeat: true })
    press({ key: 'Enter', ...modFlag })
    press({ key: modKey }, 'keyup')
    press({ key: 'Enter', ...modFlag })

    expect(actions).toEqual(['queue-attachment', 'steer-head'])
  })
})
