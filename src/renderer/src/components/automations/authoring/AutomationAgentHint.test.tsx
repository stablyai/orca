// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const openHelpLink = vi.fn()
vi.mock('@/components/sidebar/chrome/help-link-open', () => ({
  openHelpLink: (...args: unknown[]) => openHelpLink(...args)
}))

import { AutomationAgentHint } from './AutomationAgentHint'

afterEach(cleanup)

it('links the hint to the Scheduled automations docs', () => {
  render(<AutomationAgentHint />)
  fireEvent.click(screen.getByRole('link'))
  expect(openHelpLink).toHaveBeenCalledWith(
    'https://orca.dev/docs/cli/automations',
    expect.anything()
  )
})
