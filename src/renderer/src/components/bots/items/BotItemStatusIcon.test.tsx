// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { BOT_ITEM_STATUSES } from '../../../../../shared/bots/items/bot-items'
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

it('scales menu glyphs to 12 px with an inline 3-unit stroke override while preserving 10 px default', () => {
  for (const status of BOT_ITEM_STATUSES) {
    const defaultView = render(<BotItemStatusIcon status={status} />)
    expect(defaultView.container.firstElementChild?.getAttribute('class')).toContain('size-2.5')
    defaultView.unmount()

    const menuView = render(<BotItemStatusIcon status={status} size="menu" />)
    const svg = menuView.container.querySelector('svg')
    expect(menuView.container.firstElementChild).toBe(svg)
    expect(svg?.getAttribute('class')).toContain('size-3')
    if (status === 'needs_you') {
      expect(svg?.getAttribute('stroke')).toBe('none')
      expect(svg?.querySelector('circle')?.getAttribute('r')).toBe('10.2')
    } else {
      expect(svg?.style.strokeWidth).toBe('3')
    }
    menuView.unmount()
  }
})
