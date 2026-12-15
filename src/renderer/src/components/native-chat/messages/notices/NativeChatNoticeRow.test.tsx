// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { openBotSettings } from '@/components/bots/bot-settings-open'
import { CODEX_BROWSER_COMPLETION_PRESENTATION } from '../../../../../../shared/agent-session/journal/codex-browser-completion'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

vi.mock('@/components/bots/bot-settings-open', () => ({ openBotSettings: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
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

it('renders a botContext notice as a full-row clickable timeline row with hover-only arrow', () => {
  const { container } = render(
    <NativeChatNoticeRow
      block={{
        type: 'text',
        text: 'Updated soul applied · Memory edited outside this chat',
        presentation: 'bot-context',
        botContext: { botId: 'bot-1', changed: ['soul', 'memory'] }
      }}
    />
  )
  const rowButton = container.querySelector('button')
  expect(rowButton).not.toBeNull()
  expect(
    container
      .querySelector('[data-timeline-right-slot="open"]')
      ?.getAttribute('data-reveal-on-hover')
  ).toBe('true')
  fireEvent.click(rowButton!)
  expect(openBotSettings).toHaveBeenCalledWith('bot-1', undefined)
})
