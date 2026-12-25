// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { isPlainRecord } from '../../../../../../shared/validation/plain-record'
import { AdvancedNetworkSettingsSection } from './AdvancedNetworkSettingsSection'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

const rpcMock = vi.mocked(callRuntimeRpc)

describe('AdvancedNetworkSettingsSection host scope', () => {
  beforeEach(() => {
    replaceRuntimeEnvironmentRevisions([])
    rpcMock.mockReset()
    useAppStore.setState({
      settingsSearchQuery: '',
      runtimeEnvironments: [
        {
          id: 'ssh-1',
          name: 'Linux GPU',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: 'rt-1',
          endpoints: [
            { id: 'ep-1', kind: 'websocket', label: 'SSH', endpoint: 'ws://127.0.0.1:4101' }
          ],
          preferredEndpointId: 'ep-1'
        },
        {
          id: 'ssh-2',
          name: 'Build Box',
          createdAt: 2,
          updatedAt: 2,
          lastUsedAt: null,
          runtimeId: 'rt-2',
          endpoints: [
            { id: 'ep-2', kind: 'websocket', label: 'SSH', endpoint: 'ws://127.0.0.1:4102' }
          ],
          preferredEndpointId: 'ep-2'
        }
      ],
      runtimeStatusByEnvironmentId: new Map()
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('edits and clears proxy settings for an SSH host without touching desktop or other hosts', async () => {
    const localSettings = {
      ...getDefaultSettings('/home'),
      httpProxyUrl: 'http://desktop-proxy:8080',
      httpProxyBypassRules: 'desktop.local'
    }
    const updateLocalSettings = vi.fn()
    const hostSettings: Record<string, { httpProxyUrl: string; httpProxyBypassRules: string }> = {
      'ssh-1': { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: 'localhost' },
      'ssh-2': { httpProxyUrl: 'http://other-host:3128', httpProxyBypassRules: '*.other' }
    }

    rpcMock.mockImplementation(async (target, method, params) => {
      const envId = target.kind === 'environment' ? target.environmentId : ''
      if (method === 'settings.get') {
        return {
          settings: {
            ...hostSettings[envId],
            hostSettingWrites: ['httpProxyUrl', 'httpProxyBypassRules']
          }
        }
      }
      if (method === 'settings.update') {
        const current = hostSettings[envId]!
        const patch = isPlainRecord(params) ? params : {}
        hostSettings[envId] = {
          httpProxyUrl:
            typeof patch.httpProxyUrl === 'string' ? patch.httpProxyUrl : current.httpProxyUrl,
          httpProxyBypassRules:
            typeof patch.httpProxyBypassRules === 'string'
              ? patch.httpProxyBypassRules
              : current.httpProxyBypassRules
        }
        return {
          settings: {
            ...hostSettings[envId],
            hostSettingWrites: ['httpProxyUrl', 'httpProxyBypassRules']
          }
        }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })

    const { rerender } = render(
      <AdvancedNetworkSettingsSection
        key="ssh-1"
        settings={localSettings}
        updateSettings={updateLocalSettings}
        hostScope={{ target: { kind: 'environment', environmentId: 'ssh-1' }, available: true }}
      />
    )

    const urlInput = screen.getByLabelText<HTMLInputElement>('HTTP proxy')
    const bypassInput = screen.getByLabelText<HTMLTextAreaElement>('Proxy bypass rules')
    await waitFor(() => {
      expect(urlInput.value).toBe('http://127.0.0.1:7890')
      expect(bypassInput.value).toBe('localhost')
      expect(urlInput.disabled).toBe(false)
    })

    await act(async () => {
      fireEvent.change(urlInput, { target: { value: 'http://127.0.0.1:9000' } })
      fireEvent.blur(urlInput)
      fireEvent.change(bypassInput, { target: { value: '127.0.0.1, *.corp' } })
      fireEvent.blur(bypassInput)
    })

    await waitFor(() => {
      expect(hostSettings['ssh-1']).toEqual({
        httpProxyUrl: 'http://127.0.0.1:9000',
        httpProxyBypassRules: '127.0.0.1;*.corp'
      })
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()
    expect(localSettings.httpProxyUrl).toBe('http://desktop-proxy:8080')
    expect(hostSettings['ssh-2']).toEqual({
      httpProxyUrl: 'http://other-host:3128',
      httpProxyBypassRules: '*.other'
    })

    await act(async () => {
      fireEvent.change(urlInput, { target: { value: '' } })
      fireEvent.blur(urlInput)
    })
    await waitFor(() => {
      expect(hostSettings['ssh-1']?.httpProxyUrl).toBe('')
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()

    rerender(
      <AdvancedNetworkSettingsSection
        key="ssh-2"
        settings={localSettings}
        updateSettings={updateLocalSettings}
        hostScope={{ target: { kind: 'environment', environmentId: 'ssh-2' }, available: true }}
      />
    )
    const ssh2Input = screen.getByLabelText<HTMLInputElement>('HTTP proxy')
    await waitFor(() => {
      expect(ssh2Input.value).toBe('http://other-host:3128')
    })
  })

  it('disables proxy inputs when a remote host is too old to support proxy settings', async () => {
    const localSettings = getDefaultSettings('/home')
    rpcMock.mockResolvedValue({ settings: {} })

    render(
      <AdvancedNetworkSettingsSection
        key="ssh-1"
        settings={localSettings}
        updateSettings={vi.fn()}
        hostScope={{ target: { kind: 'environment', environmentId: 'ssh-1' }, available: true }}
      />
    )

    await waitFor(() => {
      expect(
        screen.getByText('Update Orca on Linux GPU to change this setting there.')
      ).toBeTruthy()
    })
    expect(screen.getByLabelText<HTMLInputElement>('HTTP proxy').disabled).toBe(true)
    expect(screen.getByLabelText<HTMLTextAreaElement>('Proxy bypass rules').disabled).toBe(true)
  })

  it('rejects SOCKS proxy URLs on an SSH host while allowing them on desktop', async () => {
    const localSettings = getDefaultSettings('/home')
    const updateLocalSettings = vi.fn()
    rpcMock.mockResolvedValue({
      settings: {
        httpProxyUrl: 'http://127.0.0.1:7890',
        httpProxyBypassRules: '',
        hostSettingWrites: ['httpProxyUrl', 'httpProxyBypassRules']
      }
    })

    const { rerender } = render(
      <AdvancedNetworkSettingsSection
        key="ssh-1"
        settings={localSettings}
        updateSettings={updateLocalSettings}
        hostScope={{ target: { kind: 'environment', environmentId: 'ssh-1' }, available: true }}
      />
    )

    const sshInput = screen.getByLabelText<HTMLInputElement>('HTTP proxy')
    await waitFor(() => {
      expect(sshInput.value).toBe('http://127.0.0.1:7890')
    })
    expect(screen.getByText('Supports http and https URLs.')).toBeTruthy()

    await act(async () => {
      fireEvent.change(sshInput, { target: { value: 'socks5://127.0.0.1:1080' } })
      fireEvent.blur(sshInput)
    })

    expect(screen.getByText('Use an http or https proxy URL on SSH hosts.')).toBeTruthy()
    expect(rpcMock).not.toHaveBeenCalledWith(expect.anything(), 'settings.update', expect.anything())

    rerender(
      <AdvancedNetworkSettingsSection
        key="local"
        settings={localSettings}
        updateSettings={updateLocalSettings}
      />
    )

    const localInput = screen.getByLabelText<HTMLInputElement>('HTTP proxy')
    expect(screen.getByText('Supports http, https, socks, socks4, and socks5 URLs.')).toBeTruthy()
    await act(async () => {
      fireEvent.change(localInput, { target: { value: 'socks5://127.0.0.1:1080' } })
      fireEvent.blur(localInput)
    })
    expect(updateLocalSettings).toHaveBeenCalledWith({
      httpProxyUrl: 'socks5://127.0.0.1:1080'
    })
  })
})
