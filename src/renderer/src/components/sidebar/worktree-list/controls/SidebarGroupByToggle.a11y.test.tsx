// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SidebarGroupByToggle } from './SidebarGroupByToggle'

afterEach(cleanup)

it('names the grouping toggle group for screen readers', () => {
  render(<SidebarGroupByToggle groupBy="none" setGroupBy={() => undefined} />)
  expect(screen.getByRole('radiogroup', { name: 'Group by' })).toBeTruthy()
})
