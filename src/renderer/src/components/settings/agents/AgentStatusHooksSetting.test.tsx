// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { AgentStatusHooksSetting } from './behavior/AgentStatusHooksSetting'

const rpcCallMock = vi.hoisted(() => vi.fn())

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcCallMock(...args)
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => true
}))

afterEach(() => {
  cleanup()
  rpcCallMock.mockReset()
})

describe('AgentStatusHooksSetting host scope', () => {
  it('reads and updates the selected remote host without changing local settings', async () => {
    let remote = { agentStatusHooksEnabled: false }
    rpcCallMock.mockImplementation(
      (_target: unknown, method: string, params?: Record<string, unknown>) => {
        if (method === 'settings.get') {
          return Promise.resolve({ settings: remote })
        }
        if (method === 'settings.update') {
          remote = { ...remote, ...params }
          return Promise.resolve({ settings: remote })
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    )
    const updateLocalSettings = vi.fn()

    render(
      <AgentStatusHooksSetting
        settings={createGlobalSettingsFixture({ agentStatusHooksEnabled: true })}
        updateSettings={updateLocalSettings}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-host' },
          available: true
        }}
      />
    )

    const toggle = await waitFor(() => {
      const el = screen.getByRole('switch', { name: 'Agent status hooks' })
      expect(el.hasAttribute('disabled')).toBe(false)
      return el
    })
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'ssh-host' },
        'settings.update',
        { agentStatusHooksEnabled: true },
        expect.objectContaining({ timeoutMs: 15_000 })
      )
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })
})
