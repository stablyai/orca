// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserPasswordAgentAccess } from '../../../../../../shared/browser/passwords/browser-password-agent-access'
import { BrowserPasswordAgentAccessField } from './BrowserPasswordAgentAccessField'

const bots = vi.hoisted((): { enabled: boolean; list: { id: string; name: string }[] } => ({
  enabled: true,
  list: []
}))
vi.mock('@/lib/bot-catalog', () => ({
  useBots: (enabled: boolean) => (enabled ? bots.list : []),
  useBotsEnabled: () => bots.enabled
}))

const HINT = /Other agents are always asked/
const allowBot1: BrowserPasswordAgentAccess = {
  mode: 'allow',
  callers: [{ kind: 'bot', botId: 'bot-1' }]
}

beforeEach(() => {
  bots.enabled = true
  bots.list = []
})

afterEach(cleanup)

it('shows the hint that other agents are asked only for Ask and Allow, not for Never', () => {
  const field = (value: BrowserPasswordAgentAccess) => (
    <BrowserPasswordAgentAccessField value={value} onChange={() => {}} />
  )
  const { rerender } = render(field({ mode: 'ask' }))
  expect(screen.queryByText(HINT)).not.toBeNull()
  rerender(field({ mode: 'never' }))
  expect(screen.queryByText(HINT)).toBeNull()
  rerender(field(allowBot1))
  expect(screen.queryByText(HINT)).not.toBeNull()
})

it('lists an allowed bot by its id while bots are off, not as deleted, and can untick it', () => {
  bots.enabled = false
  const onChange = vi.fn()
  render(<BrowserPasswordAgentAccessField value={allowBot1} onChange={onChange} />)
  expect(screen.queryByText('Deleted bot')).toBeNull()
  expect(screen.queryByText('You have no bots yet.')).toBeNull()
  screen.getByText('Bots are turned off, so Orca cannot list them here.')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Bot bot-1' }))
  expect(onChange).toHaveBeenCalledWith({ mode: 'allow', callers: [] })
})

it('with bots on, shows an allowed bot that is no longer listed as deleted', () => {
  bots.list = [{ id: 'bot-2', name: 'Forge' }]
  render(<BrowserPasswordAgentAccessField value={allowBot1} onChange={() => {}} />)
  screen.getByText('Deleted bot')
  screen.getByRole('checkbox', { name: 'Forge' })
})
