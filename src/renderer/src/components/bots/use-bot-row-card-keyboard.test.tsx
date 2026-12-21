// @vitest-environment happy-dom
// The open-state invariant of a row's card: while focus is in it, only a deliberate dismissal closes it.
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useBotRowCardKeyboard } from './use-bot-row-card-keyboard'
import { useBotRowCardPlacement } from './use-bot-row-card-placement'

afterEach(() => document.body.replaceChildren())

/** An open card whose control a mouse click has focused. */
function clickedCard() {
  const row = document.body.appendChild(document.createElement('button'))
  const card = document.body.appendChild(document.createElement('div'))
  const chip = card.appendChild(document.createElement('button'))
  const { result } = renderHook(() => useBotRowCardKeyboard(useBotRowCardPlacement()))
  act(() => {
    result.current.trigger.ref(row)
    result.current.content.ref(card)
    result.current.root.onOpenChange(true)
  })
  act(() => {
    chip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    chip.focus()
  })
  // What the hover card asks for when the pointer leaves, and after each dismissal.
  const askToClose = () => act(() => result.current.root.onOpenChange(false))
  return { result, row, chip, askToClose }
}

describe('useBotRowCardKeyboard', () => {
  it('holds a clicked card when the pointer leaves, and closes it on a press elsewhere', () => {
    const { result, chip, askToClose } = clickedCard()
    askToClose()
    expect(result.current.root.open).toBe(true)
    expect(document.activeElement).toBe(chip)

    act(() => result.current.content.onPointerDownOutside())
    askToClose()
    expect(result.current.root.open).toBe(false)
  })

  it('closes on Escape and returns focus to the row', () => {
    const { result, row, askToClose } = clickedCard()
    act(() => result.current.content.onEscapeKeyDown())
    askToClose()
    expect(result.current.root.open).toBe(false)
    expect(document.activeElement).toBe(row)
  })

  it('hands focus to the row when the focused control disables and the answer closes the card', () => {
    const row = document.body.appendChild(document.createElement('button'))
    const { result } = renderHook(() => useBotRowCardKeyboard(useBotRowCardPlacement()))
    const { container } = render(
      <div onBlur={result.current.content.onBlur}>
        <button>Merge now</button>
      </div>
    )
    const card = container.querySelector('div')
    const reply = container.querySelector('button')
    act(() => {
      result.current.trigger.ref(row)
      result.current.content.ref(card)
      result.current.root.onOpenChange(true)
    })
    // Chromium moves focus to the body, with no related target, when a focused button turns disabled.
    reply?.focus()
    reply?.blur()
    if (reply) {
      reply.disabled = true
    }
    act(() => {
      if (reply) {
        fireEvent.blur(reply)
      }
    })
    act(() => result.current.close())
    expect(document.activeElement).toBe(row)
  })
})
