// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { BROWSER_PICKER_FRAME_DOM_SCRIPT } from '#shared/browser/element-grab/browser-picker-frame-dom'
import { GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT } from './grab-guest-element-context-script'

it('resolves only the grabbed button when the reversed child path matches another element', () => {
  document.body.innerHTML = `
    <div><span><button>Save</button></span></div>
    <div><span><button>Cancel</button></span></div>
    <div><button><span>Help</span></button></div>
  `
  const cancel = document.querySelectorAll('button')[1]
  const buildSelector = new Function(
    'BUDGET',
    'clampStr',
    `${BROWSER_PICKER_FRAME_DOM_SCRIPT}${GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT}return buildSelector;`
  )({ selectorMaxLength: 100 }, (value: string, limit: number) => value.slice(0, limit))

  const matches = document.querySelectorAll(buildSelector(cancel))
  expect(matches).toHaveLength(1)
  expect(matches[0]).toBe(cancel)
})
