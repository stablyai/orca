// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createBrowserPasswordFormScanner } from './browser-password-form-scan'

describe('createBrowserPasswordFormScanner', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('recognizes a username-first form whose only Next hint is the submit button aria-label', () => {
    document.body.innerHTML = `
      <form>
        <input type="email" name="email" placeholder="Email">
        <button type="submit" aria-label="Next">→</button>
      </form>`
    const email = document.querySelector('input')
    if (!email) {
      throw new Error('email input missing')
    }
    // happy-dom has no layout; give the field a box so it counts as visible.
    email.getBoundingClientRect = () => new DOMRect(0, 0, 200, 30)

    const form = createBrowserPasswordFormScanner((input) => input.value).scanFormOf(email)

    expect(form?.parsed.kind).toBe('username-only')
    expect(form?.parsed.username?.element).toBe(email)
  })
})
