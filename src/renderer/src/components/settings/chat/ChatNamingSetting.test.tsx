// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { ChatNamingSetting } from './ChatNamingSetting'

const { mockState, rpcCallMock } = vi.hoisted(() => {
  const mockState = {
    settingsSearchQuery: '',
    runtimeEnvironments: [
      { id: 'ssh-berlin', name: 'Berlin SSH' },
      { id: 'wsl-ubuntu', name: 'Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
    ]
  }
  return { mockState, rpcCallMock: vi.fn() }
})

vi.mock('@/store/index', async () => ({
  useAppStore: (await import('zustand')).create(() => mockState)
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcCallMock(...args)
}))
vi.mock('../source-control/SourceControlActionRecipeRow', () => ({
  SourceControlActionRecipeRow: (props: {
    selectedAgent: string | null
    remoteEnvironmentId?: string
    onAgentChange: (actionId: string, value: string) => void
  }) => (
    <div
      data-testid="chat-name-recipe"
      data-selected-agent={props.selectedAgent ?? ''}
      data-remote-env={props.remoteEnvironmentId ?? ''}
    >
      <button type="button" onClick={() => props.onAgentChange('conversationName', 'codex')}>
        Pick Codex
      </button>
    </div>
  )
}))

afterEach(() => {
  cleanup()
  rpcCallMock.mockReset()
})

const baseSettings = () => getDefaultSettings('/tmp/fixture-home')

describe('ChatNamingSetting host scope', () => {
  it('reads and updates nativeChatAutoName, antigravityChatNaming, and chatNaming on a selected remote host without mutating local settings', async () => {
    let remoteSettings = {
      nativeChatAutoName: true,
      antigravityChatNaming: false,
      hostSettingWrites: ['nativeChatAutoName', 'antigravityChatNaming'],
      chatNaming: {
        recipe: { commandInputTemplate: '{basePrompt}' },
        customAgentCommand: ''
      }
    }
    rpcCallMock.mockImplementation(
      (_target: unknown, method: string, params?: Record<string, unknown>) => {
        if (method === 'settings.get') {
          return Promise.resolve({ settings: remoteSettings })
        }
        if (method === 'settings.update') {
          remoteSettings = {
            ...remoteSettings,
            ...params,
            ...(params?.chatNaming && typeof params.chatNaming === 'object'
              ? {
                  chatNaming: {
                    ...remoteSettings.chatNaming,
                    ...params.chatNaming
                  }
                }
              : {})
          }
          return Promise.resolve({ settings: remoteSettings })
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    )
    const updateLocalSettings = vi.fn()
    const writeLocalSourceControlAi = vi.fn(async () => {})

    render(
      <ChatNamingSetting
        settings={{ ...baseSettings(), nativeChatAutoName: false, antigravityChatNaming: true }}
        updateSettings={updateLocalSettings}
        writeSourceControlAiSettings={writeLocalSourceControlAi}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        forceVisible
      />
    )

    const autoToggle = await waitFor(() => {
      const el = screen.getByRole('switch', { name: 'Name chats automatically' })
      expect(el.hasAttribute('disabled')).toBe(false)
      return el
    })
    expect(autoToggle.getAttribute('aria-checked')).toBe('true')

    const agyToggle = await waitFor(() => {
      const el = screen.getByRole('switch', { name: 'Generate chat titles with Antigravity' })
      expect(el.hasAttribute('disabled')).toBe(false)
      return el
    })
    expect(agyToggle.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(agyToggle)
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'ssh-berlin' },
        'settings.update',
        { antigravityChatNaming: true },
        expect.objectContaining({ timeoutMs: 15_000 })
      )
    })

    // Disclosure follows the remote host's nativeChatAutoName (true), even though local is false.
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    const recipeRow = await waitFor(() => screen.getByTestId('chat-name-recipe'))
    expect(recipeRow.getAttribute('data-remote-env')).toBe('ssh-berlin')

    fireEvent.click(screen.getByRole('button', { name: 'Pick Codex' }))
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'ssh-berlin' },
        'settings.update',
        {
          chatNaming: {
            recipe: { agentId: 'codex' }
          }
        },
        expect.objectContaining({ timeoutMs: 15_000 })
      )
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()
    expect(writeLocalSourceControlAi).not.toHaveBeenCalled()

    fireEvent.click(autoToggle)
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'ssh-berlin' },
        'settings.update',
        { nativeChatAutoName: false },
        expect.objectContaining({ timeoutMs: 15_000 })
      )
    })
    expect(autoToggle.getAttribute('aria-checked')).toBe('false')
  })

  it('disables switches and shows unsupported notes when an older remote host omits naming settings', async () => {
    rpcCallMock.mockResolvedValue({ settings: { nativeChatAutoName: true } })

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

    const agyToggle = await waitFor(() => {
      const el = screen.getByRole('switch', { name: 'Generate chat titles with Antigravity' })
      expect(el.hasAttribute('disabled')).toBe(true)
      return el
    })
    expect(agyToggle.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    await waitFor(() => {
      expect(
        screen.getAllByText('Update Orca on Berlin SSH to change this setting there.').length
      ).toBeGreaterThanOrEqual(2)
    })
    expect(screen.queryByTestId('chat-name-recipe')).toBeNull()
  })

  it('shows a WSL host following this computer, read-only and without asking the host', () => {
    render(
      <ChatNamingSetting
        settings={{ ...baseSettings(), nativeChatAutoName: true, antigravityChatNaming: true }}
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
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.hasAttribute('disabled')).toBe(true)
    const agyToggle = screen.getByRole('switch', { name: 'Generate chat titles with Antigravity' })
    expect(agyToggle.getAttribute('aria-checked')).toBe('true')
    expect(agyToggle.hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    expect(screen.queryByTestId('chat-name-recipe')).toBeNull()
    expect(rpcCallMock).not.toHaveBeenCalled()
  })

  it('shows a not-sent naming change separately from an unconfirmed update', async () => {
    rpcCallMock.mockResolvedValue({ settings: { nativeChatAutoName: true } })
    Reflect.set(window, 'api', {
      runtimeEnvironments: { reconcileChatNamingPush: vi.fn(async () => {}) }
    })

    render(
      <ChatNamingSetting
        settings={{
          ...baseSettings(),
          remoteHostChatNamingPushState: {
            'ssh-berlin': { snapshot: true, unsent: true, pairingRevision: 7 }
          }
        }}
        updateSettings={vi.fn()}
        writeSourceControlAiSettings={async () => {}}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        forceVisible
      />
    )

    expect(await screen.findByText('Naming change not sent')).toBeDefined()
    expect(
      screen.getByText(/still has its previous setting\. Resync tries sending the change again/)
    ).toBeDefined()
    expect(screen.queryByText('Naming sync paused')).toBeNull()
    expect(screen.getByRole('button', { name: 'Resync now' })).toBeDefined()
  })

  it('shows the unconfirmed-update row when a host is both unsent and uncertain', async () => {
    rpcCallMock.mockResolvedValue({ settings: { nativeChatAutoName: true } })
    Reflect.set(window, 'api', {
      runtimeEnvironments: { reconcileChatNamingPush: vi.fn(async () => {}) }
    })

    render(
      <ChatNamingSetting
        settings={{
          ...baseSettings(),
          remoteHostChatNamingPushState: {
            'ssh-berlin': { snapshot: true, unsent: true, uncertain: true, pairingRevision: 7 }
          }
        }}
        updateSettings={vi.fn()}
        writeSourceControlAiSettings={async () => {}}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        forceVisible
      />
    )

    expect(await screen.findByText('Naming sync paused')).toBeDefined()
    expect(screen.queryByText('Naming change not sent')).toBeNull()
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
    fireEvent.click(screen.getByRole('switch', { name: 'Generate chat titles with Antigravity' }))
    expect(updateLocalSettings).toHaveBeenCalledWith({ antigravityChatNaming: true })
    expect(rpcCallMock).not.toHaveBeenCalled()
  })
})
