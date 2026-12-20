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
type Modifiers = { altKey?: boolean; keyCode?: number }

function setup() {
  const hide = vi.fn()
  const initialProps: { waiting: BotItemWaitingQuestion | null } = { waiting: question('q1') }
  const view = renderHook(
    ({ waiting }) =>
      useBotItemReplyMark({ current: null }, { current: null }, waiting, 'scope', {
        hidden: false,
        hide,
        show: () => {}
      }),
    { initialProps }
  )
  const press = (key: string, text = caretAt(0), modifiers: Modifiers = {}) => {
    const preventDefault = vi.fn()
    let took = false
    act(() => {
      took = view.result.current.keyDown(
        {
          key,
          metaKey: false,
          ctrlKey: false,
          altKey: modifiers.altKey ?? false,
          keyCode: modifiers.keyCode ?? 0,
          nativeEvent: new KeyboardEvent('keydown', { key }),
          preventDefault,
          stopPropagation: () => {}
        },
        text
      )
    })
    return { took, prevented: preventDefault.mock.calls.length > 0 }
  }
  return { view, hide, press }
}

describe('Replying to selection', () => {
  it('selects on the first Backspace at the start and hides on the second', () => {
    const { view, hide, press } = setup()
    expect(press('Backspace')).toEqual({ took: true, prevented: true })
    expect(view.result.current.selected).toBe(true)
    expect(hide).not.toHaveBeenCalled()
    expect(press('Backspace')).toEqual({ took: true, prevented: true })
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
    const untouched = { took: false, prevented: false }
    expect(press('Backspace', caretAt(4))).toEqual(untouched)
    expect(press('Backspace', caretAt(0, 4))).toEqual(untouched)
    expect(press('Backspace', caretAt(0), { altKey: true })).toEqual(untouched)
    expect(press('Backspace', caretAt(0), { keyCode: 229 })).toEqual(untouched)
    expect(view.result.current.selected).toBe(false)
  })

  it.each(['Escape', 'ArrowRight', 'a', 'Enter'])('deselects without hiding on %s', (key) => {
    const { view, hide, press } = setup()
    press('Backspace')
    press('Shift')
    expect(view.result.current.selected).toBe(true)
    press(key)
    expect(view.result.current.selected).toBe(false)
    expect(hide).not.toHaveBeenCalled()
  })

  it('drops the selection when another question takes the mark', () => {
    const { view, press } = setup()
    press('Backspace')
    view.rerender({ waiting: question('q2') })
    expect(view.result.current.selected).toBe(false)
    view.rerender({ waiting: null })
    expect(press('Backspace').took).toBe(false)
  })
})
