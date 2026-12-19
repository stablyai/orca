// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserIdentityModeStatus } from '../../../../../shared/browser/identity/browser-user-agent-mode'
import { BrowserUserAgentSetting } from './BrowserUserAgentSetting'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const identityGet = vi.fn()
const identitySet = vi.fn()

vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: () => false
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => false
}))

vi.mock('../section-layout/SearchableSetting', () => ({
  SearchableSetting: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

vi.mock('../form-controls/SettingsFormControls', () => ({
  SettingsRow: ({ control }: { control: ReactNode }) => <div>{control}</div>,
  SettingsSegmentedControl: ({
    value,
    onChange,
    options
  }: {
    value: string
    onChange: (next: 'clean' | 'native') => void
    options: { value: 'clean' | 'native'; label: string }[]
  }) => (
    <div data-testid="mode-control" data-value={value}>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  )
}))

const statusFor = (configuredMode: 'clean' | 'native'): BrowserIdentityModeStatus => ({
  identity: {
    state: 'valid',
    appliedMode: configuredMode,
    configuredMode,
    explicitSelection: true,
    restartRequired: false
  }
})

beforeEach(() => {
  identityGet.mockReset()
  identitySet.mockReset()
  identityGet.mockResolvedValue(statusFor('clean'))
  Object.assign(window, {
    api: {
      browser: {
        identityGet,
        identitySet
      }
    }
  })
})

afterEach(cleanup)

describe('BrowserUserAgentSetting stale reply guard', () => {
  it('keeps the newer selection when an earlier identitySet reply arrives last', async () => {
    const firstReply = deferred<{ ok: true; identity: BrowserIdentityModeStatus['identity'] }>()
    const secondReply = deferred<{ ok: true; identity: BrowserIdentityModeStatus['identity'] }>()
    identitySet.mockReturnValueOnce(firstReply.promise).mockReturnValueOnce(secondReply.promise)

    render(<BrowserUserAgentSetting />)

    await waitFor(() => {
      expect(screen.getByTestId('mode-control').getAttribute('data-value')).toBe('clean')
    })

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Native' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cleaned' }))
    })

    await act(async () => {
      secondReply.resolve({ ok: true, identity: statusFor('clean').identity })
      await secondReply.promise
    })
    expect(screen.getByTestId('mode-control').getAttribute('data-value')).toBe('clean')

    await act(async () => {
      firstReply.resolve({ ok: true, identity: statusFor('native').identity })
      await firstReply.promise
    })
    expect(screen.getByTestId('mode-control').getAttribute('data-value')).toBe('clean')
  })
})
