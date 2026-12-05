// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusFirstAvailable, inDocumentOrder, recoverFocusOnRemoval } from './focus-return'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function button(id: string, parent: HTMLElement = document.body): HTMLButtonElement {
  const element = document.createElement('button')
  element.id = id
  parent.append(element)
  return element
}

describe('focus return ownership', () => {
  it('uses the first live target at close, even when the original launcher was replaced', () => {
    const launcher = button('launcher')
    focusFirstAvailable([launcher])
    expect(document.activeElement?.id).toBe('launcher')
    const inert = document.createElement('div')
    inert.inert = true
    document.body.append(inert)
    const fallback = button('inert-fallback', inert)
    const disabled = button('disabled-fallback')
    disabled.disabled = true
    const current = button('current-fallback')
    launcher.remove()

    focusFirstAvailable([launcher, fallback, disabled, current])

    expect(document.activeElement?.id).toBe('current-fallback')
  })

  it('recovers only if the removal still owns the focus handoff after the commit', async () => {
    const row = document.createElement('div')
    document.body.append(row)
    const review = button('review', row)
    const next = button('next')
    const other = button('other')
    const remove = recoverFocusOnRemoval(row, () => [next])

    review.focus()
    remove()
    review.blur()
    row.remove()
    await Promise.resolve()
    expect(document.activeElement?.id).toBe('next')

    document.body.append(row)
    review.focus()
    remove()
    row.remove()
    other.focus()
    await Promise.resolve()
    expect(document.activeElement?.id).toBe('other')
  })

  it('reveals the target it focuses without moving a visible one', () => {
    const target = button('below-the-fold')
    const scroll = vi.spyOn(target, 'scrollIntoView').mockImplementation(() => {})

    expect(focusFirstAvailable([target])).toBe(true)

    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })

  it('orders targets as the page shows them, not as they were registered', () => {
    const first = button('first')
    const second = button('second')
    const third = button('third')

    expect(inDocumentOrder(new Set([third, first, second])).map((el) => el.id)).toEqual([
      'first',
      'second',
      'third'
    ])
  })

  it('moves a removed row to the next request’s Review, not its Decline', async () => {
    const answered = document.createElement('div')
    const waiting = document.createElement('div')
    document.body.append(answered, waiting)
    const reject = button('answered-review', answered)
    const nextDecline = button('next-decline', waiting)
    const nextReview = button('next-review', waiting)
    const add = button('add')
    const remove = recoverFocusOnRemoval(answered, () => [
      ...inDocumentOrder(new Set([nextReview])),
      add
    ])

    reject.focus()
    remove()
    reject.blur()
    answered.remove()
    await Promise.resolve()

    expect(document.activeElement).toBe(nextReview)
    expect(document.activeElement).not.toBe(nextDecline)
  })
})
