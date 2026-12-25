// @vitest-environment happy-dom
// Backspace at the text's start selects "Replying to" and only a second Backspace or Delete hides it;
// any other key leaves it, and the selection never outlives its question.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useBotItemReplyMark, type BotItemWaitingQuestion } from './BotItemReplyingTo'

afterEach(cleanup)

const question = (id: string): BotItemWaitingQuestion => ({
  id,
  eventId: `event-${id}`,
  line: 'Ship it?',
  replies: true,
  asker: 'Agent'
})
const caretAt = (start: number, end = start) => ({ selectionStart: start, selectionEnd: end })
type Modifiers = {
  altKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  repeat?: boolean
  keyCode?: number
}

function setup() {
  const hide = vi.fn()
  const initialProps: { waiting: BotItemWaitingQuestion | null; hidden?: boolean } = {
    waiting: question('q1')
  }
  const view = renderHook(
    ({ waiting, hidden = false }) =>
      useBotItemReplyMark({ current: null }, { current: null }, waiting, 'scope', {
        hidden,
        hide,
        show: () => {}
      }),
    { initialProps }
  )
  const press = (key: string, text = caretAt(0), modifiers: Modifiers = {}) => {
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    let took = false
    act(() => {
      took = view.result.current.keyDown(
        {
          key,
          metaKey: modifiers.metaKey ?? false,
          ctrlKey: false,
          altKey: modifiers.altKey ?? false,
          shiftKey: modifiers.shiftKey ?? false,
          repeat: modifiers.repeat ?? false,
          keyCode: modifiers.keyCode ?? 0,
          nativeEvent: new KeyboardEvent('keydown', { key }),
          preventDefault,
          stopPropagation
        },
        text
      )
    })
    return {
      took,
      prevented: preventDefault.mock.calls.length > 0,
      stopped: stopPropagation.mock.calls.length > 0
    }
  }
  return { view, hide, press }
}

describe('Replying to selection', () => {
  it('selects on the first Backspace at the start and hides on the second', () => {
    const { view, hide, press } = setup()
    expect(press('Backspace')).toMatchObject({ took: true, prevented: true })
    expect(view.result.current.selected).toBe(true)
    expect(hide).not.toHaveBeenCalled()
    expect(press('Backspace')).toMatchObject({ took: true, prevented: true })
    expect(hide).toHaveBeenCalledOnce()
    expect(view.result.current.selected).toBe(false)
  })

  it('hides on Delete while selected', () => {
    const { hide, press } = setup()
    press('Backspace')
    press('Delete')
    expect(hide).toHaveBeenCalledOnce()
  })

  it('leaves Backspace to the text away from its start, over a range, or to an IME', () => {
    const { view, press } = setup()
    const untouched = { took: false, prevented: false, stopped: false }
    expect(press('Backspace', caretAt(4))).toEqual(untouched)
    expect(press('Backspace', caretAt(0, 4))).toEqual(untouched)
    expect(press('Backspace', caretAt(0), { altKey: true })).toEqual(untouched)
    expect(press('Backspace', caretAt(0), { shiftKey: true })).toEqual(untouched)
    expect(press('Backspace', caretAt(0), { keyCode: 229 })).toEqual(untouched)
    expect(view.result.current.selected).toBe(false)
  })

  it.each<[string, Modifiers, boolean]>([
    ['Escape', {}, true],
    ['ArrowRight', {}, true],
    ['a', {}, false],
    ['Enter', {}, false],
    ['ArrowRight', { shiftKey: true }, false],
    ['Backspace', { shiftKey: true }, false],
    ['Delete', { shiftKey: true }, false],
    ['ArrowRight', { metaKey: true }, false]
  ])('deselects without hiding on %s %o', (key, modifiers, consumed) => {
    const { view, hide, press } = setup()
    press('Backspace')
    press('Shift')
    expect(view.result.current.selected).toBe(true)
    expect(press(key, caretAt(0), modifiers)).toEqual({
      took: consumed,
      prevented: consumed,
      stopped: consumed
    })
    expect(view.result.current.selected).toBe(false)
    expect(hide).not.toHaveBeenCalled()
  })

  it('neither selects nor hides on a held Backspace', () => {
    const { view, hide, press } = setup()
    expect(press('Backspace', caretAt(0), { repeat: true })).toEqual({
      took: false,
      prevented: false,
      stopped: false
    })
    expect(view.result.current.selected).toBe(false)
    press('Backspace')
    expect(press('Backspace', caretAt(0), { repeat: true })).toMatchObject({
      took: true,
      prevented: true
    })
    expect(view.result.current.selected).toBe(true)
    expect(hide).not.toHaveBeenCalled()
  })

  it('drops the selection when another question takes the mark', () => {
    const { view, press } = setup()
    press('Backspace')
    view.rerender({ waiting: question('q2') })
    expect(view.result.current.selected).toBe(false)
    view.rerender({ waiting: question('q1') })
    expect(view.result.current.selected).toBe(false)
    view.rerender({ waiting: null })
    expect(press('Backspace').took).toBe(false)
  })

  it('drops the selection when the mark hides and shows again', () => {
    const { view, press } = setup()
    press('Backspace')
    view.rerender({ waiting: question('q1'), hidden: true })
    view.rerender({ waiting: question('q1'), hidden: false })
    expect(view.result.current.selected).toBe(false)
    press('Backspace')
    act(() => view.result.current.show())
    expect(view.result.current.selected).toBe(false)
  })
})
