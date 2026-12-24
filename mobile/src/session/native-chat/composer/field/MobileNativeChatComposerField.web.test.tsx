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
import {
  NATIVE_CHAT_STEER_CHORD_HOLD_MS,
  type NativeChatSteerChordHold
} from '../../../../../../src/shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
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
  annotationCount?: number
  onSteerHead?: () => boolean
  onSendAlternate?: () => void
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
  let latestChord: ReturnType<typeof useMobileNativeChatSteerChordPreview> | null = null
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
      annotationCount: opts.annotationCount,
      structured: null,
      agent: null,
      snapshot: undefined,
      followUp: { action: 'steer', offersChoice: true },
      steerHead: {
        steers: () => true,
        run: () => opts.onSteerHead?.() ?? true,
        interrupts: false,
        light: () => {}
      },
      pickerOpen: false,
      sendAlternate: () => opts.onSendAlternate?.()
    })
    latestChord = steerChord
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
    rerender: () => act(() => bump()),
    readChord: () => latestChord!
  }
}

function startComp(editor: HTMLElement, text: string): void {
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  updateComp(editor, text)
}

function updateComp(editor: HTMLElement, text: string): void {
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

  it('keeps a committed update without compositionstart when the draft has not reset', () => {
    const changes: string[] = []
    const { editor } = mount({ rewrite: (next) => (changes.push(next), null) })
    editor.focus()
    act(() => {
      updateComp(editor, '保持苹果')
      editor.firstChild!.textContent = '保持苹果'
      setCaret(editor.firstChild!.firstChild!, 4)
      editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }))
    })
    expect(changes.at(-1)).toBe('保持苹果')
  })

  it('keeps a bot picked mid-Pinyin intact when iOS commits the old candidate late', () => {
    const changes: string[] = []
    const { editor, setValue } = mount({ rewrite: (next) => (changes.push(next), null) })
    const type = (text: string, caret: number) => {
      editor.firstChild!.textContent = text
      setCaret(editor.firstChild!.firstChild!, caret)
    }
    const endComp = () =>
      act(() => {
        editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }))
      })
    editor.focus()
    act(() => {
      startComp(editor, 'n')
      type('@n', 2)
    })
    const focused: string[] = []
    const onFocusIn = (event: FocusEvent) =>
      void (event.target instanceof Element && focused.push(event.target.tagName))
    document.addEventListener('focusin', onFocusIn)
    setValue('@Nora ')
    document.removeEventListener('focusin', onFocusIn)
    expect([focused, document.activeElement === editor]).toEqual([['TEXTAREA', 'DIV'], true])

    // Event order recorded on iOS 26.5: the late commit has no compositionstart.
    changes.length = 0
    act(() => {
      updateComp(editor, '你')
      type('@你ora ', 2)
    })
    endComp()
    expect([editor.textContent, document.getSelection()!.anchorOffset, changes]).toEqual([
      '@Nora ',
      6,
      []
    ])

    act(() => {
      type('@Nora abc', 9)
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }))
      updateComp(editor, '你')
      type('@你ora abc', 2)
    })
    endComp()
    expect([editor.textContent, changes.at(-1)]).toEqual(['@Nora abc', '@Nora abc'])

    act(() => {
      startComp(editor, '你好')
      type('@Nora abc你好', 11)
    })
    endComp()
    expect([editor.textContent, changes.at(-1)]).toEqual(['@Nora abc你好', '@Nora abc你好'])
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
    const press = (init: KeyboardEventInit) =>
      act(() => {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
        )
      })

    editor.focus()
    startComp(editor, '한')
    editor.firstChild!.textContent = 'abc한'

    // Mid-Hangul Mod+Enter queues a marked synthetic blur/refocus without ending the hold.
    press({ key: modKey, ...modFlag })
    press({ key: 'Enter', keyCode: 13, ...modFlag, isComposing: true })
    expect([
      document.activeElement === editor,
      onBlur.mock.calls.length,
      editor.textContent
    ]).toEqual([true, 0, ''])

    press({ key: 'Enter', ...modFlag })
    expect(actions).toEqual(['queue:abc한'])

    // Window blur ends the hold so the next empty Mod+Enter steers once.
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    press({ key: 'Enter', ...modFlag })
    expect(actions).toEqual(['queue:abc한', 'steer-head'])
  })

  it('treats pending annotations as a draft for steer-chord preview instead of steering the queued head', () => {
    vi.useFakeTimers()
    try {
      const modKey = primaryModifierKey()
      const modFlag = modKey === 'Meta' ? { metaKey: true } : { ctrlKey: true }

      const steerHeadWithAnnotations = vi.fn(() => true)
      const sendAlternateWithAnnotations = vi.fn()
      const annotated = mount({
        initialValue: '',
        annotationCount: 2,
        onSteerHead: steerHeadWithAnnotations,
        onSendAlternate: sendAlternateWithAnnotations
      })
      annotated.editor.focus()
      act(() => {
        annotated.editor.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: modKey, ...modFlag })
        )
      })
      act(() => {
        vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
      })
      expect(annotated.readChord().preview).toBe('queue')
      act(() => {
        annotated.readChord().runPreview()
      })
      expect(sendAlternateWithAnnotations).toHaveBeenCalledTimes(1)
      expect(steerHeadWithAnnotations).not.toHaveBeenCalled()

      const steerHeadEmpty = vi.fn(() => true)
      const sendAlternateEmpty = vi.fn()
      const empty = mount({
        initialValue: '',
        annotationCount: 0,
        onSteerHead: steerHeadEmpty,
        onSendAlternate: sendAlternateEmpty
      })
      empty.editor.focus()
      act(() => {
        empty.editor.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: modKey, ...modFlag })
        )
      })
      act(() => {
        vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
      })
      expect(empty.readChord().preview).toBe('steer-queued')
      act(() => {
        empty.readChord().runPreview()
      })
      expect(steerHeadEmpty).toHaveBeenCalledTimes(1)
      expect(sendAlternateEmpty).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
