// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { openKittyPane } from './terminal-pane-input-test-harness'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function dispatchCtrlC(
  textarea: HTMLTextAreaElement,
  type: 'keydown' | 'keyup',
  options: { repeat?: boolean; claimed?: boolean } = {}
): boolean {
  const event = new KeyboardEvent(type, {
    key: 'c',
    code: 'KeyC',
    ctrlKey: true,
    bubbles: true,
    cancelable: true
  })
  Object.defineProperty(event, 'keyCode', { value: 67 })
  Object.defineProperty(event, 'repeat', { value: options.repeat === true })
  // The global keybinding hook claims an app-bound chord by preventing its keydown.
  if (options.claimed && type === 'keydown') {
    event.preventDefault()
  }
  textarea.dispatchEvent(event)
  return event.defaultPrevented
}

it('keeps a claimed Ctrl+C app-owned through auto-repeat instead of sending SIGINT per repeat', async () => {
  const { sent, textarea } = await openKittyPane('')

  dispatchCtrlC(textarea, 'keydown', { claimed: true })
  dispatchCtrlC(textarea, 'keydown', { claimed: true, repeat: true })
  dispatchCtrlC(textarea, 'keydown', { repeat: true })
  dispatchCtrlC(textarea, 'keyup')

  expect(sent).toEqual([])
})

it('keeps unclaimed Ctrl+C interrupting on every keydown including repeats', async () => {
  const { sent, textarea } = await openKittyPane('')

  dispatchCtrlC(textarea, 'keydown')
  dispatchCtrlC(textarea, 'keydown', { repeat: true })
  dispatchCtrlC(textarea, 'keyup')

  expect(sent).toEqual(['\x03', '\x03'])
})

it('returns to unclaimed behavior on the next press after a claimed hold ends', async () => {
  const { sent, textarea } = await openKittyPane('')

  dispatchCtrlC(textarea, 'keydown', { claimed: true })
  dispatchCtrlC(textarea, 'keyup')
  dispatchCtrlC(textarea, 'keydown')

  expect(sent).toEqual(['\x03'])
})
