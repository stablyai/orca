// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SettingsGroup, SettingsGroupScrollRows } from './SettingsGroup'

afterEach(cleanup)

function renderRows(count: number): HTMLElement {
  const rows = Array.from({ length: count }, (_, index) => (
    <div key={index} data-settings-row="">
      Row {index + 1}
    </div>
  ))
  const { container } = render(
    <SettingsGroup title="List">
      <SettingsGroupScrollRows rowCount={rows.length} maxHeightClassName="max-h-[10rem]">
        {rows}
      </SettingsGroupScrollRows>
    </SettingsGroup>
  )
  return container
}

it('renders five or fewer rows as plain card rows', () => {
  const container = renderRows(5)
  expect(container.querySelector('[data-settings-scroll-rows]')).toBeNull()
  const body = container.querySelector('[data-settings-group-body]')
  expect(body?.children).toHaveLength(5)
})

it('caps six or more rows in a scroller that keeps every row', () => {
  const container = renderRows(8)
  const wrapper = container.querySelector('[data-settings-scroll-rows]')
  const scroller = wrapper?.firstElementChild
  expect(scroller?.className).toContain('overflow-y-auto')
  expect(scroller?.className).toContain('scrollbar-sleek')
  expect(scroller?.className).toContain('max-h-[10rem]')
  expect(wrapper?.querySelectorAll('[data-settings-row]')).toHaveLength(8)
})
