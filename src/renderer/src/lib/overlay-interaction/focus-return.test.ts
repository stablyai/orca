// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { focusFirstAvailable, recoverFocusOnRemoval } from './focus-return'

afterEach(() => document.body.replaceChildren())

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
})
