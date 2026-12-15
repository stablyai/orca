// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

const FOREIGN_ORG_DETAIL =
  "Claude's earlier thinking was written while you were signed in to another organization. See docs for more: https://platform.claude.com/docs/en/build-with-claude/preserved-thinking"

it('collapses the cross-organization thinking warning to its heading until opened', () => {
  render(
    <NativeChatNoticeRow
      block={{
        type: 'text',
        tone: 'warning',
        text: `Claude can't use thinking from another organization\n${FOREIGN_ORG_DETAIL}`
      }}
    />
  )
  const heading = screen.getByRole('button', {
    name: "Claude can't use thinking from another organization"
  })
  expect(heading.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(/earlier thinking/)).toBeNull()

  fireEvent.click(heading)

  expect(heading.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(/earlier thinking/)).toBeTruthy()
  expect(screen.getByRole('link').getAttribute('href')).toBe(
    'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking'
  )
})

it('keeps other warnings expanded', () => {
  render(
    <NativeChatNoticeRow
      block={{
        type: 'text',
        tone: 'warning',
        text: 'Automatic continue cancelled\nClaude Code exited during the wait.'
      }}
    />
  )
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByText(/exited during the wait/)).toBeTruthy()
})
