// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Command, CommandInput } from './command'

afterEach(cleanup)

// Why: dom-accessibility-api stops at cmdk's empty aria-labelledby, while Chromium (accname 1.2)
// falls through to aria-label, so these assert the attribute Chromium names the combobox from.
describe('CommandInput accessible name', () => {
  it('names the search box from its placeholder', () => {
    render(
      <Command>
        <CommandInput placeholder="Search repo branches..." />
      </Command>
    )
    const input = screen.getByRole('combobox')
    expect(input.getAttribute('aria-label')).toBe('Search repo branches...')
    expect(input.hasAttribute('aria-placeholder')).toBe(false)
  })

  it('keeps an explicit aria-label over the placeholder', () => {
    render(
      <Command>
        <CommandInput placeholder="Search..." aria-label="Search bots" />
      </Command>
    )
    expect(screen.getByRole('combobox').getAttribute('aria-label')).toBe('Search bots')
  })
})
