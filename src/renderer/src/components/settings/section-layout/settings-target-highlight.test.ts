// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import {
  applySettingsTargetHighlightBleed,
  resolveSettingsHighlightElement
} from './settings-target-highlight'

afterEach(() => {
  document.body.innerHTML = ''
})

it('never treats the bordered Settings page panel as a setting card', () => {
  document.body.innerHTML = `
    <div data-settings-card style="border: 1px solid; border-radius: 8px">
      <section id="section">
        <h3>Claude</h3>
        <div data-settings-group-card id="group-card"></div>
      </section>
      <div id="loose-row"></div>
    </div>`
  const section = document.getElementById('section')!
  const looseRow = document.getElementById('loose-row')!

  expect(resolveSettingsHighlightElement(section)).toBe(document.getElementById('group-card'))
  applySettingsTargetHighlightBleed(looseRow)
  expect(looseRow.hasAttribute('data-settings-target-loose')).toBe(true)
  expect(looseRow.style.getPropertyValue('--settings-target-bleed-left')).toBe('')
})
