// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { BotItemStatusIcon } from './BotItemStatusIcon'

afterEach(cleanup)

it('draws In progress as a still half-filled ring, never a spinner', () => {
  const { container } = render(<BotItemStatusIcon status="working" />)
  const glyph = container.firstElementChild
  expect(glyph?.tagName.toLowerCase()).toBe('svg')
  expect(glyph?.getAttribute('class')).toContain('text-agent-working')
  expect(container.querySelector('[data-agent-spinner]')).toBeNull()
  expect(container.querySelector('.agent-working-spinner')).toBeNull()
  expect(container.querySelector('path')?.getAttribute('d')).toBe('M12 4.4a7.6 7.6 0 0 1 0 15.2z')
})
