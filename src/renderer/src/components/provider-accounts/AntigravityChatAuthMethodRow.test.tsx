// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AntigravityChatAuthConfig } from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AntigravityAddAccountMenu } from '../settings/accounts/providers/AntigravityAddAccountMenu'
import { AntigravityChatAuthMethodRow } from './AntigravityChatAuthMethodRow'
import { AntigravityAgyAccountRows } from '../settings/accounts/providers/AntigravityAgyAccountRows'
import { useAntigravityChatAuth, type AntigravityChatAuth } from './use-antigravity-chat-auth'
import {
  callAntigravityChatApiKey,
  callAntigravityChatAuthConfig
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'

vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', () => ({
  callAntigravityChatApiKey: vi.fn(() => new Promise(() => {})),
  callAntigravityChatAuthConfig: vi.fn()
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (target: unknown) =>
    target ? 'supported' : 'unknown'
}))
vi.mock('@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection', () => ({
  useAntigravityChatAuthDetection: () => null
}))
const configCall = vi.mocked(callAntigravityChatAuthConfig)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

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
    retry: vi.fn(),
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
  expect(screen.getByText('New chats use this key · pay per use')).toBeTruthy()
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

it('offers Edit settings for a project method, a Retry after a failed read, nothing under Google', async () => {
  renderRow(auth({ method: 'oauth-business', gcpProject: 'p', gcpLocation: 'us-central1' }))
  expect(screen.getByText('New chats use this login · p · us-central1')).toBeTruthy()
  await open('More actions for Gemini Enterprise')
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
  vi.mocked(callAntigravityChatApiKey).mockResolvedValue({ saved: true, inEnvironment: false })
  const chat = auth({ method: 'gemini-api-key' }, { editing: 'gemini-api-key' })
  const onSaved = renderRow(chat)
  fireEvent.change(screen.getByLabelText('Gemini API key'), { target: { value: 'new-key' } })
  await act(async () => {
    fireEvent.submit(screen.getByLabelText('Gemini API key').closest('form')!)
  })
  expect(callAntigravityChatApiKey).toHaveBeenLastCalledWith(
    { kind: 'local' },
    { kind: 'save', apiKey: 'new-key' }
  )
  expect(chat.save).not.toHaveBeenCalled()
  expect(onSaved).not.toHaveBeenCalled()
  expect(chat.edit).toHaveBeenCalledWith(null)
})

it('offers other methods only once the saved one is read, and retries a failed read', async () => {
  const first = deferred<unknown>()
  configCall.mockReturnValueOnce(first.promise as never)
  const { result } = renderHook(() => useAntigravityChatAuth({ kind: 'local' }, true))
  expect(result.current.otherMethods).toEqual([])
  await act(async () => first.reject(new Error('busy')))
  expect(result.current.otherMethods).toEqual([])
  configCall.mockResolvedValueOnce({ method: 'agent-platform', gcpProject: 'p' } as never)
  await act(async () => result.current.retry())
  expect(result.current.config).toEqual({ method: 'agent-platform', gcpProject: 'p' })
  expect(result.current.otherMethods).toContain('agent-platform')
})

it('ignores a save that finishes after its form closed or its host changed', async () => {
  configCall.mockResolvedValue({ method: 'oauth-personal' } as never)
  const { result, rerender } = renderHook(
    ({ id }) => useAntigravityChatAuth({ kind: 'environment', environmentId: id }, true),
    { initialProps: { id: 'a' } }
  )
  await act(async () => {})
  for (const retire of [() => result.current.edit('oauth-business'), () => rerender({ id: 'b' })]) {
    const write = deferred<unknown>()
    configCall.mockReturnValueOnce(write.promise as never)
    act(() => result.current.edit('agent-platform'))
    const saved = result.current.save({ method: 'agent-platform' })
    act(retire)
    await act(async () => write.resolve({ method: 'agent-platform' }))
    await expect(saved).resolves.toBe(false)
  }
})

it('tells a terminal-only active account and WSL how to add one', () => {
  const state = {
    accounts: [
      {
        id: 'a',
        email: null,
        displayName: 'Primary',
        subject: 'a',
        authMethod: 'consumer',
        createdAt: 1,
        updatedAt: 1
      }
    ],
    activeAccountId: 'a',
    selectedAccountId: 'a',
    currentAccount: { email: null, subject: 'a', authMethod: 'consumer', identityKnown: true }
  }
  render(
    <TooltipProvider>
      <AntigravityAgyAccountRows
        state={state}
        error={null}
        busy={false}
        windowsHost={false}
        run={() => {}}
        terminalOnly
      />
    </TooltipProvider>
  )
  expect(screen.getByText('agy in the terminal uses this account')).toBeTruthy()
  expect(screen.getByText(/run \/logout in agy, sign in again, then Save/)).toBeTruthy()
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
