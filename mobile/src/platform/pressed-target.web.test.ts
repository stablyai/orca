// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { startOpeningWhatWasPressed } from './pressed-target.web'

const answered: string[] = []

function showApproval(command: string): HTMLButtonElement {
  const allow = document.createElement('button')
  allow.addEventListener('click', () => answered.push(command))
  document.body.replaceChildren(allow)
  return allow
}

function finger(type: 'touchstart' | 'touchend' | 'click', target: Element): void {
  const event =
    type === 'click'
      ? new MouseEvent(type, { bubbles: true, detail: 1 })
      : new Event(type, { bubbles: true })
  Object.defineProperty(event, 'isTrusted', { value: true })
  Object.defineProperty(event, 'touches', {
    value: type === 'touchstart' ? [{ clientX: 5, clientY: 5 }] : []
  })
  target.dispatchEvent(event)
}

// The browser clicks what is under the lifting finger, which can be the next command's Allow.
it('allows nothing when the pressed approval was replaced before the finger lifted', () => {
  // Long after the last touch, as a single tap is.
  vi.spyOn(performance, 'now').mockReturnValue(60_000)
  startOpeningWhatWasPressed()
  const first = showApproval('pnpm test')
  finger('touchstart', first)
  const next = showApproval('git branch -D old')
  finger('touchend', first)
  finger('click', next)
  expect(answered).toEqual([])

  finger('touchstart', next)
  finger('touchend', next)
  finger('click', next)
  expect(answered).toEqual(['git branch -D old'])
})
