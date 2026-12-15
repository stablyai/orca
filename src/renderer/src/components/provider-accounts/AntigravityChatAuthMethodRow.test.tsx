// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AntigravityChatAuthConfig } from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AntigravityAddAccountMenu } from '../settings/accounts/providers/AntigravityAddAccountMenu'
import { AntigravityChatAuthMethodRow } from './AntigravityChatAuthMethodRow'
import { AntigravityAgyAccountRows } from '../settings/accounts/providers/AntigravityAgyAccountRows'
import {
  chatsSkipGoogleLogin,
  useAntigravityChatAuth,
  type AntigravityChatAuth
} from './use-antigravity-chat-auth'
import {
  callAntigravityChatApiKey,
  callAntigravityChatAuthConfig
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'

vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', () => ({
  callAntigravityChatApiKey: vi.fn(async () => ({ saved: true, inEnvironment: false })),
  callAntigravityChatAuthConfig: vi.fn()
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (t: unknown) => (t ? 'supported' : 'unknown')
}))
vi.mock('@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection', () => ({
  useAntigravityChatAuthDetection: () => null
}))
const configCall = vi.mocked(callAntigravityChatAuthConfig)

afterEach(cleanup)

function auth(
  config: AntigravityChatAuthConfig | null,
  overrides: Partial<AntigravityChatAuth> = {}
): AntigravityChatAuth {
  const plain = { gateway: false, error: null, pending: false, editing: null }
  const calls = { retry: vi.fn(), save: vi.fn(async () => true), edit: vi.fn() }
  const otherMethods = ['oauth-business', 'gemini-api-key', 'agent-platform'] as const
  return { ...plain, ...calls, otherMethods, config, skipsGoogleLogin: false, ...overrides }
}

const open = (label: string) => fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' })

function renderRow(chat: AntigravityChatAuth, onSaved = vi.fn()) {
  const row = (auth: AntigravityChatAuth) => (
    <AntigravityChatAuthMethodRow owner={{ kind: 'local' }} auth={auth} onSaved={onSaved} indent />
  )
  const { rerender } = render(row(chat), { wrapper: TooltipProvider })
  return Object.assign(onSaved, { show: (next: AntigravityChatAuth) => rerender(row(next)) })
}

it('lists only the methods the host supports, Google first, and opens the picked one', async () => {
  const onPick = vi.fn()
  const menu = { provider: 'Antigravity', googleBlocked: undefined, onGoogle: () => {}, onPick }
  render(<AntigravityAddAccountMenu {...menu} gateway otherMethods={['oauth-business']} />, {
    wrapper: TooltipProvider
  })
  open('Add Antigravity account')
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
  expect(screen.getByText('New chats use this key · pay per use')).toBeTruthy()
  expect(screen.queryByText('Switch')).toBeNull()
  expect(screen.queryByText('Active')).toBeNull()
  open('More actions for Gemini API key')
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Replace key…',
    'Use Google account instead'
  ])
  await act(async () => fireEvent.click(screen.getByText('Use Google account instead')))
  expect(chat.save).toHaveBeenCalledWith({ method: 'oauth-personal' })
  expect(onSaved).toHaveBeenCalled()
  vi.mocked(chat.save).mockRejectedValueOnce(new Error('Switch failed'))
  open('More actions for Gemini API key')
  await act(async () => fireEvent.click(screen.getByText('Use Google account instead')))
  expect(screen.getByText('Switch failed')).toBeTruthy()
  // Replacing the active key clears it too, though the saved method doesn't change.
  onSaved.show({ ...chat, editing: 'gemini-api-key' })
  fireEvent.change(screen.getByLabelText('Gemini API key'), { target: { value: 'k' } })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })))
  onSaved.show(chat)
  expect(screen.queryByText('Switch failed')).toBeNull()
})

it('offers Edit settings for a project method, a Retry after a failed read, nothing under Google', async () => {
  renderRow(auth({ method: 'oauth-business', gcpProject: 'p', gcpLocation: 'us-central1' }))
  expect(screen.getByText('New chats use the active account · p · us-central1')).toBeTruthy()
  open('More actions for Gemini Enterprise')
  expect(screen.getByText('Edit settings…')).toBeTruthy()
  cleanup()
  const failed = auth(null, { error: "Orca couldn't load your Antigravity sign-in settings." })
  renderRow(failed)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(failed.retry).toHaveBeenCalled()
  cleanup()
  renderRow(auth({ method: 'oauth-personal' }))
  expect(document.body.textContent).toBe('')
})

it('replacing an active key stores only the key: no method apply and no account re-read', async () => {
  const chat = auth({ method: 'gemini-api-key' }, { editing: 'gemini-api-key' })
  const onSaved = renderRow(chat)
  fireEvent.change(screen.getByLabelText('Gemini API key'), { target: { value: 'new-key' } })
  const form = screen.getByLabelText('Gemini API key').closest('form')
  await act(async () => form && fireEvent.submit(form))
  const sent = { kind: 'save', apiKey: 'new-key' }
  expect(callAntigravityChatApiKey).toHaveBeenLastCalledWith({ kind: 'local' }, sent)
  expect(chat.save).not.toHaveBeenCalled()
  expect(onSaved).not.toHaveBeenCalled()
  expect(chat.edit).toHaveBeenCalledWith(null)
  cleanup()
  renderRow(auth({ method: 'oauth-personal' }, { editing: 'gemini-api-key' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Replace key' }))
  fireEvent.change(screen.getByLabelText('Gemini API key'), { target: { value: 'k' } })
  expect(screen.getAllByRole('button', { name: 'Save' }).at(-1)?.hasAttribute('disabled')).toBe(
    true
  )
})

it('offers other methods once the saved one is read, retries, and keeps it through a failed re-read', async () => {
  const first = Promise.withResolvers<AntigravityChatAuthConfig | null>()
  configCall.mockReturnValueOnce(first.promise)
  const { result } = renderHook(() => useAntigravityChatAuth({ kind: 'local' }, true))
  expect(result.current.otherMethods).toEqual([])
  await act(async () => first.reject(new Error('busy')))
  expect(result.current.otherMethods).toEqual([])
  configCall.mockResolvedValueOnce({ method: 'gemini-api-key' })
  await act(async () => result.current.retry())
  expect(result.current.otherMethods).toContain('agent-platform')
  configCall.mockRejectedValueOnce(new Error('timeout'))
  await act(async () => result.current.retry())
  expect(result.current.config).toEqual({ method: 'gemini-api-key' })
  expect(result.current.error).toBeTruthy()
})

it('ignores a save that finishes after its form closed or its host changed', async () => {
  configCall.mockResolvedValue({ method: 'oauth-personal' })
  const { result, rerender } = renderHook(
    ({ id }) => useAntigravityChatAuth({ kind: 'environment', environmentId: id }, true),
    { initialProps: { id: 'a' } }
  )
  await act(async () => {})
  for (const retire of [() => result.current.edit('oauth-business'), () => rerender({ id: 'b' })]) {
    const write = Promise.withResolvers<AntigravityChatAuthConfig | null>()
    configCall.mockReturnValueOnce(write.promise)
    act(() => result.current.edit('agent-platform'))
    const saved = result.current.save({ method: 'agent-platform' })
    act(retire)
    await act(async () => write.resolve({ method: 'agent-platform' }))
    await expect(saved).resolves.toBe(false)
  }
})

it('tells a terminal-only active account and WSL how to add one', () => {
  const login = { email: null, subject: 'a', authMethod: 'consumer', identityKnown: true }
  const account = { ...login, id: 'a', displayName: 'Primary', createdAt: 1, updatedAt: 1 }
  const state = { accounts: [account], activeAccountId: 'a', selectedAccountId: 'a' }
  const rows = { error: null, busy: false, windowsHost: false, run: () => {}, terminalOnly: true }
  render(<AntigravityAgyAccountRows {...rows} state={{ ...state, currentAccount: login }} />, {
    wrapper: TooltipProvider
  })
  expect(screen.getByText('agy in the terminal uses this account')).toBeTruthy()
  expect(screen.getByText(/run \/logout in agy, sign in again, then Save/)).toBeTruthy()
  cleanup()
  render(
    <AntigravityAgyAccountRows
      {...rows}
      state={{ ...state, currentAccount: login, agyAdcAuth: true }}
    />
  )
  expect(screen.queryByText('agy in the terminal uses this account')).toBeNull()
  // Enterprise chats still use agy's Google login; a key or gcloud doesn't.
  const enterprise = { method: 'oauth-business', gcpProject: 'p', gcpLocation: 'l' } as const
  const others = [enterprise, { method: 'gemini-api-key' }, { method: 'agent-platform' }] as const
  expect(others.map(chatsSkipGoogleLogin)).toEqual([false, true, true])
})

it('a form search unmounted mid-save neither refreshes nor closes its successor', async () => {
  const write = Promise.withResolvers<boolean>()
  const chat = auth({ method: 'agent-platform' }, { editing: 'agent-platform' })
  vi.mocked(chat.save).mockReturnValue(write.promise)
  const onSaved = renderRow(chat)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  cleanup()
  renderRow(chat, onSaved)
  await act(async () => write.resolve(true))
  expect(onSaved).not.toHaveBeenCalled()
  expect(chat.edit).not.toHaveBeenCalled()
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
  await act(async () => fireEvent.click(save))
  const sent = { method: 'oauth-business', gcpProject: 'proj', gcpLocation: 'us-central1' }
  expect(chat.save).toHaveBeenCalledWith(sent)
  expect(onSaved).toHaveBeenCalled()
})
