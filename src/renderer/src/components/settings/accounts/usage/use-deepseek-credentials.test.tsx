// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callDeepSeekCredentials: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: vi.fn() } }))
vi.mock('../../../../store/index', () => {
  const state = { recordFeatureInteraction: vi.fn() }
  return { useAppStore: (selector: (s: typeof state) => unknown) => selector(state) }
})
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string) => `t:${key}`
}))
vi.mock('@/runtime/provider-accounts/usage/runtime-usage-credentials-client', () => ({
  callDeepSeekCredentials: mocks.callDeepSeekCredentials,
  UsageCredentialsHostOutdatedError: class extends Error {}
}))

const { useDeepSeekCredentials } = await import('./use-deepseek-credentials')

const READY_STATUS = { apiKeyConfigured: false, envKeyConfigured: false, apiKeyProtection: null }

async function failClear(reply: () => Promise<unknown>): Promise<unknown> {
  mocks.callDeepSeekCredentials.mockImplementation((_owner: unknown, action: string) =>
    action === 'getStatus' ? Promise.resolve(READY_STATUS) : reply()
  )
  const { result } = renderHook(() => useDeepSeekCredentials(1))
  await waitFor(() => expect(result.current.status).toEqual(READY_STATUS))
  await act(() => result.current.clearApiKey())
  expect(mocks.toastError).toHaveBeenCalledTimes(1)
  return mocks.toastError.mock.calls[0][1]
}

describe('useDeepSeekCredentials failure toast', () => {
  beforeEach(() => {
    mocks.callDeepSeekCredentials.mockReset()
    mocks.toastError.mockReset()
  })
  afterEach(cleanup)

  it('localizes the host-only refusal when the host returns no credential status', async () => {
    const options = await failClear(() => Promise.resolve(null))
    expect(options).toEqual({
      description: 't:auto.components.settings.DeepSeekAccountsSection.hostOnly'
    })
  })

  it('keeps the host message but drops the Electron IPC wrapper', async () => {
    const options = await failClear(() =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'deepseekCredentials:clearApiKey': Error: DeepSeek API key must be a single line"
        )
      )
    )
    expect(options).toEqual({ description: 'DeepSeek API key must be a single line' })
  })
})
