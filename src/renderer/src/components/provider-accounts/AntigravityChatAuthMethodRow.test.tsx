// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AntigravityChatAuthConfig } from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AntigravityAddAccountMenu } from '../settings/accounts/providers/AntigravityAddAccountMenu'
import { AntigravityChatAuthMethodRow } from './AntigravityChatAuthMethodRow'
import type { AntigravityChatAuth } from './use-antigravity-chat-auth'

vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', () => ({
  callAntigravityChatApiKey: vi.fn(() => new Promise(() => {}))
}))

afterEach(cleanup)

function auth(
  config: AntigravityChatAuthConfig | null,
  overrides: Partial<AntigravityChatAuth> = {}
): AntigravityChatAuth {
  return {
    otherMethods: ['oauth-business', 'gemini-api-key', 'agent-platform'],
    gateway: false,
    config,
    error: null,
    pending: false,
    save: vi.fn(async () => true),
    editing: null,
    edit: vi.fn(),
    ...overrides
  }
}

async function open(label: string): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(screen.getByLabelText(label), { pointerType: 'mouse', button: 0 })
  })
}

function renderRow(chat: AntigravityChatAuth, onSaved = vi.fn()) {
  render(
    <TooltipProvider>
      <AntigravityChatAuthMethodRow
        owner={{ kind: 'local' }}
        auth={chat}
        indent
        onSaved={onSaved}
      />
    </TooltipProvider>
  )
  return onSaved
}

it('lists only the methods the host supports, Google first, and opens the picked one', async () => {
  const onPick = vi.fn()
  render(
    <TooltipProvider>
      <AntigravityAddAccountMenu
        provider="Antigravity"
        googleBlocked={undefined}
        gateway
        otherMethods={['oauth-business']}
        onGoogle={() => {}}
        onPick={onPick}
      />
    </TooltipProvider>
  )
  await open('Add Antigravity account')
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Configured gatewayYour configured Antigravity gateway',
    "Gemini EnterpriseYour organization's license"
  ])
  fireEvent.click(screen.getByText('Gemini Enterprise'))
  expect(onPick).toHaveBeenCalledWith('oauth-business')
})

it('shows a key method as a row with no Switch or Active tag, and switches back to Google', async () => {
  const chat = auth({ method: 'gemini-api-key' })
  const onSaved = renderRow(chat)
  expect(screen.getByText('pay per use')).toBeTruthy()
  expect(screen.queryByText('Switch')).toBeNull()
  expect(screen.queryByText('Active')).toBeNull()
  await open('More actions for Gemini API key')
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Replace key…',
    'Use Google account instead'
  ])
  await act(async () => {
    fireEvent.click(screen.getByText('Use Google account instead'))
  })
  expect(chat.save).toHaveBeenCalledWith({ method: 'oauth-personal' })
  expect(onSaved).toHaveBeenCalled()
})

it('offers Edit settings for a project method and shows nothing under Google sign-in', async () => {
  renderRow(auth({ method: 'agent-platform', gcpProject: 'demo' }))
  await open('More actions for Google Agent Platform')
  expect(screen.getByText('Edit settings…')).toBeTruthy()
  cleanup()
  renderRow(auth({ method: 'oauth-personal' }))
  expect(document.body.textContent).toBe('')
})

it('saves an Enterprise form only on Save; Cancel keeps the saved method', async () => {
  const chat = auth({ method: 'oauth-personal' }, { editing: 'oauth-business' })
  const onSaved = renderRow(chat)
  const save = screen.getByRole('button', { name: 'Save' })
  expect(save.hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('Google Cloud project'), { target: { value: 'proj' } })
  fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'us-central1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(chat.save).not.toHaveBeenCalled()
  expect(chat.edit).toHaveBeenCalledWith(null)
  await act(async () => {
    fireEvent.click(save)
  })
  expect(chat.save).toHaveBeenCalledWith({
    method: 'oauth-business',
    gcpProject: 'proj',
    gcpLocation: 'us-central1'
  })
  expect(onSaved).toHaveBeenCalled()
})
