// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getByRole, queryByRole } from '@testing-library/dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isMacPlatform } from '../pane/routing/native-chat-shortcut'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import {
  questionContextMaxCopyHeight,
  questionHeaderScrollThreshold
} from './NativeChatQuestionContextOverlay'
import type { NativeChatQuestionCardProps } from './NativeChatQuestionCardParts'

const rect = (top: number, height: number, width = 400): DOMRect =>
  new DOMRect(0, top, width, height)

describe('NativeChatQuestionContextOverlay invariants', () => {
  let container: HTMLDivElement
  let root: Root
  let roCallbacks: ResizeObserverCallback[] = []

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    roCallbacks = []
    class FakeResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function renderCard(props: Partial<NativeChatQuestionCardProps>): void {
    act(() => {
      root.render(
        <NativeChatQuestionCard
          prompt={{
            questions: [{ question: 'Default question', multiSelect: false, options: [] }]
          }}
          onAnswer={vi.fn()}
          shouldFocus
          {...props}
        />
      )
    })
  }

  function mockGeometry(opts: {
    headerH: number
    srWidth: number
    srHeight: number
    expandedOverlayH: number
    caretOffsetTop?: number
  }) {
    const state = { ...opts }
    const scrollEl = container.querySelector<HTMLElement>('.native-chat-question-card-scroll')!
    const headerEl = scrollEl.querySelector<HTMLElement>('[data-native-chat-dock-pinned]')!
    Object.defineProperty(headerEl, 'offsetHeight', {
      configurable: true,
      get: () => state.headerH
    })
    Object.defineProperty(scrollEl, 'clientWidth', { configurable: true, get: () => state.srWidth })
    Object.defineProperty(scrollEl, 'clientHeight', {
      configurable: true,
      get: () => state.srHeight
    })
    Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, get: () => 900 })
    scrollEl.getBoundingClientRect = () => rect(0, state.srHeight, state.srWidth)
    const ta = container.querySelector<HTMLTextAreaElement>('textarea')
    if (ta) {
      ta.getBoundingClientRect = () =>
        rect(state.headerH - scrollEl.scrollTop, 500, state.srWidth - 28)
    }
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this === headerEl) {
        return state.headerH
      }
      if (this.hasAttribute('data-native-chat-question-context-overlay')) {
        return this.getAttribute('data-native-chat-question-context-overlay') === 'expanded'
          ? state.expandedOverlayH
          : 34
      }
      return 20
    })
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.tagName === 'SPAN' ? (state.caretOffsetTop ?? 0) : 0
    })
    const triggerResize = () => {
      act(() => {
        const entries: ResizeObserverEntry[] = []
        const snapshot = [...roCallbacks]
        const observer: ResizeObserver = {
          observe() {},
          unobserve() {},
          disconnect() {}
        }
        for (const cb of snapshot) {
          cb(entries, observer)
        }
      })
    }
    triggerResize()
    return { state, scrollEl, triggerResize }
  }

  it('computes header scroll threshold and line-snapped peek cap cleanly', () => {
    expect(questionHeaderScrollThreshold(176)).toBe(140)
    expect(questionHeaderScrollThreshold(40)).toBe(16)
    expect(questionHeaderScrollThreshold(0)).toBe(0)
    expect(questionContextMaxCopyHeight(152)).toBe(54)
    expect(questionContextMaxCopyHeight(204)).toBe(90)
    expect(questionContextMaxCopyHeight(100)).toBe(36)
  })

  it('reveals full header without stealing textarea focus on near-header Full in roomy panes, and falls back to Back to draft on ultra-short panes', () => {
    renderCard({
      prompt: {
        questions: [
          {
            question: 'Explain the rollout sequence and rollback checks.',
            multiSelect: false,
            options: []
          }
        ]
      },
      freeTextInputs: [{ multiline: true, initialValue: 'Line 1\nLine 2\nLine 3\nLine 4' }]
    })
    const { state, scrollEl, triggerResize } = mockGeometry({
      headerH: 176,
      srWidth: 420,
      srHeight: 300,
      expandedOverlayH: 106,
      caretOffsetTop: 18
    })
    const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      ta.focus()
      ta.setSelectionRange(2, 6)
      scrollEl.scrollTop = 146
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    act(() => getByRole(container, 'button', { name: /Full/ }).click())
    expect(scrollEl.scrollTop).toBe(0)
    expect(document.activeElement).toBe(ta)
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 6])
    expect(queryByRole(container, 'button', { name: 'Back to draft' })).toBeNull()

    state.srHeight = 130
    state.caretOffsetTop = 100
    triggerResize()
    act(() => {
      scrollEl.scrollTop = 210
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    act(() => getByRole(container, 'button', { name: /Question/ }).click())
    const backBtn = getByRole(container, 'button', { name: 'Back to draft' })
    expect(scrollEl.scrollTop).toBe(0)
    expect(document.activeElement).toBe(backBtn)
    act(() => {
      backBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(scrollEl.scrollTop).toBe(210)
    expect(document.activeElement).toBe(ta)
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 6])
  })

  it('reframes active caret on open-peek cap growth and shrinks with unchanged cap, while skipping inactive/compact growth and same-side scroll dispatches', () => {
    const renderQuestion = vi.fn((content: string) => <span>{content}</span>)
    renderCard({
      prompt: {
        questions: [
          { question: 'Describe migration checkpoints.', multiSelect: false, options: [] }
        ]
      },
      look: { renderQuestion },
      freeTextInputs: [{ multiline: true, initialValue: 'Draft content\nMore lines\nEven more' }]
    })
    const { state, scrollEl, triggerResize } = mockGeometry({
      headerH: 176,
      srWidth: 420,
      srHeight: 152,
      expandedOverlayH: 70,
      caretOffsetTop: 164
    })
    const ta = container.querySelector<HTMLTextAreaElement>('textarea')!

    // Inactive typing growth never allocates mirror DOM or queries scroll region.
    const appendSpy = vi.spyOn(document.body, 'appendChild')
    const querySpy = vi.spyOn(scrollEl, 'querySelector')
    state.srHeight = 180
    triggerResize()
    expect(appendSpy).not.toHaveBeenCalled()
    expect(querySpy).not.toHaveBeenCalled()

    // Reset to 152px, open Full, and verify same-side scrolls do not re-render overlay.
    state.srHeight = 152
    triggerResize()
    act(() => {
      ta.focus()
      scrollEl.scrollTop = 290
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    act(() => getByRole(container, 'button', { name: /Full/ }).click())
    expect(scrollEl.scrollTop).toBe(262)
    renderQuestion.mockClear()
    act(() => {
      scrollEl.scrollTop = 266
      scrollEl.dispatchEvent(new Event('scroll'))
      scrollEl.scrollTop = 262
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    expect(renderQuestion).not.toHaveBeenCalled()

    // D2-B1: grow 152->204 (committed overlay 106 -> scrollTop 226).
    state.srHeight = 204
    state.expandedOverlayH = 106
    triggerResize()
    expect(scrollEl.scrollTop).toBe(226)

    // C3-B1 case A: grow 152->204 when caret=250..270 would cross threshold and not fit at scrollTop=0 -> Back to draft fallback.
    state.srHeight = 152
    state.expandedOverlayH = 70
    state.caretOffsetTop = 74
    act(() => {
      scrollEl.scrollTop = 200
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    triggerResize()
    expect(scrollEl.scrollTop).toBe(172)
    state.srHeight = 204
    state.expandedOverlayH = 106
    triggerResize()
    expect(scrollEl.scrollTop).toBe(0)
    const backAfterGrow = getByRole(container, 'button', { name: 'Back to draft' })
    expect(document.activeElement).toBe(backAfterGrow)
    act(() => backAfterGrow.click())
    expect(scrollEl.scrollTop).toBe(172)
    expect(document.activeElement).toBe(ta)

    // C3-B1 case B: shrink 304->172 with unchanged cap=90 reframes bottom caret=340..360 into view.
    state.srHeight = 304
    state.expandedOverlayH = 106
    state.caretOffsetTop = 164
    triggerResize()
    act(() => {
      scrollEl.scrollTop = 160
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    act(() => getByRole(container, 'button', { name: /Full/ }).click())
    state.srHeight = 172
    triggerResize()
    expect(scrollEl.scrollTop).toBe(196)

    // Shrinking below 148px collapses expanded Full to compact Question bar.
    state.srHeight = 130
    triggerResize()
    expect(queryByRole(container, 'button', { name: 'Less' })).toBeNull()
    expect(getByRole(container, 'button', { name: /Question/ })).toBeTruthy()
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('preserves live edits, caret, and unrelated focus when closing Full, supports inline-answer cards without reframing footer textarea, and submits multiline only on Cmd/Ctrl+Enter', () => {
    const onAnswer = vi.fn()
    renderCard({
      prompt: {
        questions: [
          {
            question: 'Explain rollback criteria.',
            multiSelect: false,
            options: [{ label: 'Option A' }]
          },
          { question: 'Step 2', multiSelect: false, options: [] }
        ]
      },
      freeTextInputs: [{ multiline: true }, undefined],
      onAnswer
    })
    const { scrollEl } = mockGeometry({
      headerH: 140,
      srWidth: 420,
      srHeight: 200,
      expandedOverlayH: 72,
      caretOffsetTop: 260
    })
    const ta = container.querySelector<HTMLTextAreaElement>('textarea')!
    const setValue = (next: string, start: number, end = start): void => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, next)
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        ta.setSelectionRange(start, end)
      })
    }
    setValue('Hello world suffix', 6, 11)
    act(() => {
      ta.focus()
      scrollEl.scrollTop = 200
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    expect(
      container.querySelector('[data-native-chat-question-context-overlay]')?.textContent
    ).toContain('1 / 2')
    act(() => getByRole(container, 'button', { name: /Full/ }).click())
    setValue('Hello X suffix', 7, 7)
    act(() => {
      ta.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(document.activeElement).toBe(ta)
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([7, 7])
    expect(ta.value).toBe('Hello X suffix')

    // Unrelated surviving control keeps focus when closing Full via Escape.
    act(() => getByRole(container, 'button', { name: /Full/ }).click())
    const optionBtn = container.querySelector<HTMLButtonElement>(
      '[data-native-chat-question-option]'
    )!
    act(() => optionBtn.focus())
    act(() => {
      optionBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(document.activeElement).toBe(optionBtn)

    // Multiline Enter inserts newline; only Cmd/Ctrl+Enter advances/submits.
    act(() => ta.focus())
    act(() =>
      ta.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      )
    )
    expect(container.textContent).toContain('1 / 2')
    const mod = isMacPlatform() ? { metaKey: true } : { ctrlKey: true }
    act(() => {
      ta.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ...mod, bubbles: true, cancelable: true })
      )
    })
    expect(container.textContent).toContain('2 / 2')
  })

  it('preserves pinned footer textarea focus and selection across Full/Less and Back to draft without triggering digit shortcuts', () => {
    const onAnswer = vi.fn()
    renderCard({
      prompt: {
        questions: [
          {
            question:
              'Which migration strategy should we use across our multi-tenant environments while preserving zero downtime?',
            options: [
              { label: 'Option A', description: 'First choice' },
              { label: 'Option B', description: 'Second choice' }
            ],
            multiSelect: false
          }
        ]
      },
      onAnswer
    })
    const { state, scrollEl, triggerResize } = mockGeometry({
      headerH: 176,
      srWidth: 380,
      srHeight: 200,
      expandedOverlayH: 70
    })
    const ta = container.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    expect(scrollEl.contains(ta)).toBe(false)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        ta,
        'pinned draft'
      )
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.focus()
      ta.setSelectionRange(2, 6)
      scrollEl.scrollTop = 180
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    // Pointer Full keeps focus on pinned footer textarea (never moves focus to Less).
    act(() => getByRole(container, 'button', { name: /Full/ }).click())
    expect(document.activeElement).toBe(ta)
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 6])
    act(() => getByRole(container, 'button', { name: 'Less' }).click())
    expect(document.activeElement).toBe(ta)

    // Short pane Question -> Back to draft restores pinned textarea focus/selection so typing "1" never picks option 1.
    state.srHeight = 120
    triggerResize()
    act(() => getByRole(container, 'button', { name: /Question/ }).click())
    const backBtn = getByRole(container, 'button', { name: 'Back to draft' })
    expect(document.activeElement).toBe(backBtn)
    expect(backBtn.parentElement?.className).toContain('basis-full')
    expect(scrollEl.scrollTop).toBe(0)
    act(() => backBtn.click())
    expect(scrollEl.scrollTop).toBe(180)
    expect(document.activeElement).toBe(ta)
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 6])
    act(() => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }))
    })
    expect(onAnswer).not.toHaveBeenCalled()
  })
})
