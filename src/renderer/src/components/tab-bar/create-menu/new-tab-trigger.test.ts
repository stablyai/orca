// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { newTabTriggerToFocus, type NewTabTrigger } from './new-tab-trigger'

function mountTrigger(session = 1): NewTabTrigger {
  const button = document.createElement('button')
  button.textContent = '+'
  document.body.append(button)
  return { ref: { current: button }, session: { current: session }, onOpenChange: () => {} }
}

afterEach(() => {
  document.body.replaceChildren()
})

it('hands focus back to + after a pick from the current open of its menu', () => {
  const trigger = mountTrigger()
  expect(newTabTriggerToFocus(trigger, 1, 'menu')).toBe(trigger.ref.current)
  expect(newTabTriggerToFocus(trigger, 1, 'dialog')).toBe(trigger.ref.current)
})

it('ignores a pick from an earlier open of the menu, such as one reopened mid-close', () => {
  const trigger = mountTrigger(2)
  expect(newTabTriggerToFocus(trigger, 1, 'menu')).toBeNull()
  expect(newTabTriggerToFocus(trigger, 1, 'dialog')).toBeNull()
})

it('leaves focus alone once + is gone, as after a move to another workspace', () => {
  const trigger = mountTrigger()
  trigger.ref.current?.remove()
  expect(newTabTriggerToFocus(trigger, 1, 'menu')).toBeNull()
})

it('leaves a dialog the pick opened in charge of focus while the menu closes', () => {
  const trigger = mountTrigger()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  const cancel = document.createElement('button')
  dialog.append(cancel)
  document.body.append(dialog)
  cancel.focus()
  expect(newTabTriggerToFocus(trigger, 1, 'menu')).toBeNull()
  // The same dialog closing hands focus back.
  expect(newTabTriggerToFocus(trigger, 1, 'dialog')).toBe(trigger.ref.current)
})

it('never takes focus from a newer action outside the closing surface', () => {
  const trigger = mountTrigger()
  const composer = document.createElement('textarea')
  document.body.append(composer)
  composer.focus()
  expect(newTabTriggerToFocus(trigger, 1, 'menu')).toBeNull()
  expect(newTabTriggerToFocus(trigger, 1, 'dialog')).toBeNull()
})
