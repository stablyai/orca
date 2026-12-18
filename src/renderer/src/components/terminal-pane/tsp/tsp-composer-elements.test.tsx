// @vitest-environment happy-dom
import { cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TSP_COMPOSER_ELEMENTS } from './tsp-composer-elements'
import { buildTspEditorSegments, snapTspTextOffset } from './tsp-editor-segments'
import { renderTspFixture } from './tsp-static-document.test-fixture'

afterEach(cleanup)

function textBeforeCaret(container: HTMLElement): string | null {
  const caret = container.querySelector('[data-tsp-caret]')
  if (!caret) {
    return null
  }
  const range = document.createRange()
  const box = container.querySelector('[role="textbox"]')
  if (!box) {
    return null
  }
  range.setStart(box, 0)
  range.setEndBefore(caret)
  return range.toString()
}

describe('editor segments', () => {
  it('never splits a surrogate pair', () => {
    const text = 'a😀b'
    expect(snapTspTextOffset(text, 2)).toBe(1)
    expect(snapTspTextOffset(text, 3)).toBe(3)
    expect(snapTspTextOffset(text, 99)).toBe(4)
    expect(snapTspTextOffset(text, -3)).toBe(0)
  })

  it('cuts runs at decorations, selection and caret', () => {
    const segments = buildTspEditorSegments({
      text: 'hello world',
      cursor: 11,
      anchor: 6,
      decor: [{ from: 0, to: 5, s: 'code' }],
      showCaret: true
    })
    expect(segments).toEqual([
      { type: 'text', text: 'hello', tokens: 'code', fx: undefined, selected: false },
      { type: 'text', text: ' ', tokens: '', fx: undefined, selected: false },
      { type: 'text', text: 'world', tokens: '', fx: undefined, selected: true },
      { type: 'caret' }
    ])
  })
  it('keeps the listed order of overlapping decorations', () => {
    const segments = buildTspEditorSegments({
      text: 'abcd',
      cursor: 0,
      anchor: undefined,
      decor: [
        { from: 1, to: 4, s: 'later' },
        { from: 0, to: 2, s: 'first', fx: 'pulse' }
      ],
      showCaret: false
    })
    expect(segments).toEqual([
      { type: 'text', text: 'a', tokens: 'first', fx: 'pulse', selected: false },
      { type: 'text', text: 'b', tokens: 'later first', fx: 'pulse', selected: false },
      { type: 'text', text: 'cd', tokens: 'later', fx: undefined, selected: false }
    ])
  })
})

describe('editor element', () => {
  const editor = (props: Record<string, unknown>) => ({ id: 'ed', k: 'editor', p: props })

  it('draws the caret at the UTF-16 cursor when focused, past an emoji', () => {
    const view = renderTspFixture(editor({ text: 'a😀b', cursor: 3 }), TSP_COMPOSER_ELEMENTS, {
      focusId: 'ed'
    })
    expect(textBeforeCaret(view.container)).toBe('a😀')
  })

  it('snaps a cursor inside a surrogate pair to its start', () => {
    const view = renderTspFixture(editor({ text: 'a😀b', cursor: 2 }), TSP_COMPOSER_ELEMENTS, {
      focusId: 'ed'
    })
    expect(textBeforeCaret(view.container)).toBe('a')
  })

  it('shows the ghost after the caret and the placeholder only while empty', () => {
    const view = renderTspFixture(
      editor({ text: 'git st', cursor: 6, ghost: 'atus', placeholder: 'Ask anything' }),
      TSP_COMPOSER_ELEMENTS,
      { focusId: 'ed' }
    )
    expect(view.container.textContent).toContain('git status')
    expect(view.container.textContent).not.toContain('Ask anything')
    const empty = renderTspFixture(
      editor({ text: '', placeholder: 'Ask anything' }),
      TSP_COMPOSER_ELEMENTS
    )
    expect(empty.container.textContent).toContain('Ask anything')
    expect(empty.container.querySelector('[data-tsp-caret]')).toBeNull()
  })

  it('marks the selection between anchor and cursor', () => {
    const view = renderTspFixture(
      editor({ text: 'abcdef', cursor: 1, anchor: 4 }),
      TSP_COMPOSER_ELEMENTS,
      {
        focusId: 'ed'
      }
    )
    const selected = view.container.querySelectorAll('[data-selected]')
    expect([...selected].map((node) => node.textContent).join('')).toBe('bcd')
  })

  it('asks for focus on click only when not focused', () => {
    const unfocused = renderTspFixture(editor({ text: 'x' }), TSP_COMPOSER_ELEMENTS)
    fireEvent.click(unfocused.getByRole('textbox'))
    expect(unfocused.events).toEqual([{ ev: 'focus', id: 'ed' }])
    unfocused.unmount()

    const focused = renderTspFixture(editor({ text: 'x' }), TSP_COMPOSER_ELEMENTS, {
      focusId: 'ed'
    })
    fireEvent.click(focused.getByRole('textbox'))
    expect(focused.events).toEqual([])
  })

  it('names the textbox from its placeholder when nothing else does', () => {
    const view = renderTspFixture(
      editor({ text: '', placeholder: 'Search settings' }),
      TSP_COMPOSER_ELEMENTS
    )
    expect(view.getByRole('textbox', { name: 'Search settings' })).toBeTruthy()
  })

  it('draws no caret in a readonly editor', () => {
    const view = renderTspFixture(editor({ text: 'x', readonly: true }), TSP_COMPOSER_ELEMENTS, {
      focusId: 'ed'
    })
    expect(view.container.querySelector('[data-tsp-caret]')).toBeNull()
  })
})

describe('status segments', () => {
  it('sends a segment click as an action, splitting `act=value`', () => {
    const view = renderTspFixture(
      {
        id: 'bar',
        k: 'status',
        c: [
          {
            id: 'model',
            k: 'seg',
            p: { spans: [{ t: 'opus' }], actions: { click: 'status.model' } }
          },
          { id: 'agent', k: 'seg', p: { text: 'tray', actions: { click: 'tray.open=a1' } } },
          { id: 'cost', k: 'seg', p: { text: '$0.18', side: 'right' } }
        ]
      },
      TSP_COMPOSER_ELEMENTS
    )
    fireEvent.click(view.getByText('opus'))
    fireEvent.click(view.getByText('tray'))
    fireEvent.click(view.getByText('$0.18'))
    expect(view.events).toEqual([
      { ev: 'action', id: 'model', act: 'status.model' },
      { ev: 'action', id: 'agent', act: 'tray.open', value: 'a1' }
    ])
    expect(view.getByText('$0.18').closest('[data-tsp-kind="seg"]')?.className).toContain('order-2')
  })
})
