// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CODEX_BROWSER_COMPLETION_PRESENTATION } from '../../../../../../shared/agent-session/journal/codex-browser-completion'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

afterEach(() => {
  cleanup()
})

it('renders a Codex browser completion as an activity row with its title', () => {
  render(
    <NativeChatNoticeRow
      block={{
        type: 'text',
        text: 'Checked the browser settings',
        presentation: CODEX_BROWSER_COMPLETION_PRESENTATION
      }}
    />
  )
  const title = screen.getByTitle('Checked the browser settings')
  expect(title.textContent).toBe('Checked the browser settings')
})
