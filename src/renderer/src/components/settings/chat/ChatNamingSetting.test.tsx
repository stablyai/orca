// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { ChatNamingSetting } from './ChatNamingSetting'

const { mockState, useAppStoreMock, rpcCallMock } = vi.hoisted(() => {
  const mockState = {
    settingsSearchQuery: '',
    runtimeEnvironments: [
      { id: 'ssh-berlin', name: 'Berlin SSH' },
      { id: 'wsl-ubuntu', name: 'Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
    ]
  }
  const useAppStoreMock = Object.assign(
    (selector?: (state: typeof mockState) => unknown) =>
      selector ? selector(mockState) : mockState,
    { getState: () => mockState }
  )
  return {
    mockState,
    useAppStoreMock,
    rpcCallMock: vi.fn()
  }
})

vi.mock('@/store/index', () => ({ useAppStore: useAppStoreMock }))
vi.mock('@/store', () => ({ useAppStore: useAppStoreMock }))
vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (selector: (state: typeof mockState) => unknown) => selector(mockState)
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcCallMock(...args)
}))
vi.mock('../source-control/SourceControlActionRecipeRow', () => ({
  SourceControlActionRecipeRow: () => <div data-testid="local-chat-name-recipe" />
}))

afterEach(() => {
  cleanup()
  rpcCallMock.mockReset()
})

const baseSettings = () => getDefaultSettings('/tmp/fixture-home')

describe('ChatNamingSetting host scope', () => {
  it('reads and updates nativeChatAutoName on a selected remote host without mutating local settings', async () => {
    rpcCallMock.mockImplementation((_target: unknown, method: string) => {
      if (method === 'settings.get') {
        return Promise.resolve({ settings: { nativeChatAutoName: true } })
      }
      if (method === 'settings.update') {
        return Promise.resolve({ settings: { nativeChatAutoName: false } })
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    })
    const updateLocalSettings = vi.fn()

    render(
      <ChatNamingSetting
        settings={{ ...baseSettings(), nativeChatAutoName: true }}
        updateSettings={updateLocalSettings}
        writeSourceControlAiSettings={async () => {}}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        forceVisible
      />
    )

    const toggle = await waitFor(() => {
      const el = screen.getByRole('switch', { name: 'Name chats automatically' })
      expect(el.hasAttribute('disabled')).toBe(false)
      return el
    })
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'ssh-berlin' },
        'settings.update',
        { nativeChatAutoName: false },
        expect.objectContaining({ timeoutMs: 15_000 })
      )
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('disables the switch and explains when an older remote host omits nativeChatAutoName', async () => {
    rpcCallMock.mockResolvedValue({ settings: {} })

    render(
      <ChatNamingSetting
        settings={baseSettings()}
        updateSettings={vi.fn()}
        writeSourceControlAiSettings={async () => {}}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        forceVisible
      />
    )

    await waitFor(() => {
      expect(
        screen.getByText('Update Orca on Berlin SSH to change this setting there.')
      ).toBeDefined()
    })
    const toggle = screen.getByRole('switch', { name: 'Name chats automatically' })
    expect(toggle.hasAttribute('disabled')).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('shows a WSL host following this computer, read-only and without asking the host', () => {
    render(
      <ChatNamingSetting
        settings={{ ...baseSettings(), nativeChatAutoName: false }}
        updateSettings={vi.fn()}
        writeSourceControlAiSettings={async () => {}}
        hostScope={{
          target: { kind: 'environment', environmentId: 'wsl-ubuntu' },
          available: true
        }}
        forceVisible
      />
    )

    const toggle = screen.getByRole('switch', { name: 'Name chats automatically' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(/^Ubuntu follows this computer’s setting\./)).toBeDefined()
    expect(rpcCallMock).not.toHaveBeenCalled()
  })

  it('updates local settings and shows local naming recipe controls when scoped to this machine', () => {
    const updateLocalSettings = vi.fn()

    render(
      <ChatNamingSetting
        settings={{ ...baseSettings(), nativeChatAutoName: true }}
        updateSettings={updateLocalSettings}
        writeSourceControlAiSettings={async () => {}}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        forceVisible
      />
    )

    expect(screen.getByText('Generate chat titles with Antigravity')).toBeDefined()
    fireEvent.click(screen.getByRole('switch', { name: 'Name chats automatically' }))
    expect(updateLocalSettings).toHaveBeenCalledWith({ nativeChatAutoName: false })
    expect(rpcCallMock).not.toHaveBeenCalled()
  })

  it('keeps the local-only naming rows reachable with a remote host selected', () => {
    rpcCallMock.mockResolvedValue({ settings: { nativeChatAutoName: true } })

    render(
      <ChatNamingSetting
        settings={{ ...baseSettings(), nativeChatAutoName: true }}
        updateSettings={vi.fn()}
        writeSourceControlAiSettings={async () => {}}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        forceVisible
      />
    )

    expect(screen.getByText('Generate chat titles with Antigravity')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    expect(screen.getByTestId('local-chat-name-recipe')).toBeDefined()
  })
})
