// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import { IntegrationsPane } from '../../settings/integrations/IntegrationsPane'
import { BitbucketIntegrationCard } from './bitbucket-integration-card'
import { GitCodeIntegrationCard } from './GitCodeIntegrationCard'
import { getPreflightIntegrationStatuses } from './integrations-pane-status'
import {
  usePickedPreflightCardStatuses,
  type PreflightCardStatuses
} from './source-control-preflight-card-status'

const { call } = vi.hoisted(() => ({
  call: vi.fn<
    (
      target: unknown,
      method: string,
      params?: unknown,
      options?: { signal?: AbortSignal }
    ) => Promise<unknown>
  >()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: call }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))

const environmentId = 'review-host'
const scope: SettingsHostScope = {
  target: { kind: 'environment', environmentId },
  available: true
}

function seedStore(usePairedHost: boolean): void {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/test'),
      activeRuntimeEnvironmentId: usePairedHost ? environmentId : null
    },
    preflightStatus: {
      git: { installed: true },
      gh: { installed: true, authenticated: true },
      bitbucket: { configured: true, authenticated: true, account: 'store-account' }
    },
    preflightStatusHost: {
      target: usePairedHost ? scope.target : { kind: 'local' },
      followsWorkspace: false
    },
    preflightStatusChecked: true,
    refreshPreflightStatus: async () => {}
  })
  useAppStore.setState({
    preflightStatusContextKey: localPreflightContextKey(
      getLocalPreflightContext(useAppStore.getState())
    )
  })
}

const originalApi = window.api

afterEach(() => {
  cleanup()
  window.api = originalApi
  replaceRuntimeEnvironmentRevisions([])
  useAppStore.setState(useAppStore.getInitialState(), true)
  call.mockReset()
})

it('shares one picked-host preflight and retries the pane without showing store data', async () => {
  seedStore(false)
  let reachable = false
  call.mockImplementation(async (_, method) => {
    if (method === 'preflight.check') {
      if (!reachable) {
        throw new Error('offline')
      }
      return {
        git: { installed: true },
        gh: { installed: false, authenticated: false },
        glab: { installed: true, authenticated: true },
        bitbucket: { configured: true, authenticated: true, account: 'picked-account' }
      }
    }
    if (method === 'settings.get') {
      return { settings: { hostSettingWrites: ['bitbucket'] } }
    }
    return { configured: false, connected: false, source: 'none' }
  })
  const { unmount } = render(
    <TooltipProvider>
      <IntegrationsPane hostScope={scope} />
    </TooltipProvider>
  )
  const providerRead = () => call.mock.calls.filter(([, method]) => method === 'preflight.check')
  await waitFor(() => {
    const rows = screen
      .getAllByText(/Couldn't reach/)
      .map((note) => note.closest('[id^="integrations-"]')?.id)
    expect(rows.sort()).toEqual([
      'integrations-azure-devops',
      'integrations-bitbucket',
      'integrations-gitcode',
      'integrations-gitea',
      'integrations-github',
      'integrations-gitlab'
    ])
  })
  expect(screen.queryByText(/store-account/)).toBeNull()
  expect(providerRead()).toEqual([
    [
      scope.target,
      'preflight.check',
      { force: false },
      { signal: expect.any(AbortSignal), timeoutMs: 15_000 }
    ]
  ])

  reachable = true
  const gitHub = document.getElementById('integrations-github')!
  fireEvent.click(within(gitHub).getByRole('button', { name: /GitHub/ }))
  fireEvent.click(within(gitHub).getByRole('button', { name: 'Re-check' }))
  await screen.findByText('picked-account · Pull requests and build statuses')
  expect(screen.queryByText(/Couldn't reach/)).toBeNull()
  expect(providerRead()).toHaveLength(2)
  expect(providerRead()[1]?.[2]).toEqual({ force: true })
  const signal = providerRead()[1]?.[3]?.signal
  unmount()
  expect(signal?.aborted).toBe(true)
})

it('uses same-host store preflight status while gating Bitbucket writes on the picked pairing', async () => {
  seedStore(true)
  let writesAdvertised = false
  call.mockImplementation(async (_, method) => {
    if (method === 'settings.get') {
      return { settings: { hostSettingWrites: writesAdvertised ? ['bitbucket'] : [] } }
    }
    if (method === 'bitbucket.status') {
      return {
        configured: true,
        source: 'stored',
        account: null,
        authMode: 'token',
        email: null,
        baseUrl: null
      }
    }
    if (method === 'bitbucket.connect') {
      return { ok: true, account: 'qa-account' }
    }
    if (method === 'bitbucket.disconnect') {
      return { ok: true }
    }
    throw new Error(method)
  })
  const publish = (pairingRevision: number) =>
    replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision }])
  publish(7)
  render(
    <TooltipProvider>
      <BitbucketIntegrationCard hostScope={scope} />
    </TooltipProvider>
  )
  await screen.findByText('store-account · Pull requests and build statuses')
  expect(screen.getByText(/Update Orca on .* to change its Bitbucket credentials/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Disconnect Bitbucket' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit credentials' })).toBeNull()
  expect(call.mock.calls.map(([, method]) => method)).not.toContain('preflight.check')

  writesAdvertised = true
  act(() => publish(8))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit credentials' }))
  fireEvent.change(await screen.findByPlaceholderText(/token/i), { target: { value: 'qa-token' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(call).toHaveBeenCalledWith(
    scope.target,
    'bitbucket.connect',
    expect.objectContaining({ accessToken: 'qa-token' }),
    { timeoutMs: 30_000, expectedEnvironmentPairingRevision: 8 }
  )
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Bitbucket' }))
  })
  expect(call).toHaveBeenCalledWith(scope.target, 'bitbucket.disconnect', undefined, {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision: 8
  })
})

it('forwards picked unreachableNote and uses refreshAfterWrite on local Bitbucket disconnect', async () => {
  seedStore(true)
  const localDisconnect = vi.fn(async () => {})
  window.api = {
    ...originalApi,
    bitbucket: {
      status: async () => ({
        configured: true,
        source: 'stored',
        account: 'local-account',
        authMode: 'token',
        email: null,
        baseUrl: null
      }),
      connect: async () => ({ ok: true as const, account: null }),
      disconnect: localDisconnect
    }
  }
  const localScope: SettingsHostScope = { target: { kind: 'local' }, available: true }
  const refresh = vi.fn()
  const refreshAfterWrite = vi.fn()
  const baseCard: PreflightCardStatuses = {
    statuses: getPreflightIntegrationStatuses(
      {
        git: { installed: true },
        gh: { installed: false, authenticated: false },
        bitbucket: { configured: true, authenticated: true, account: 'local-account' }
      },
      new Set()
    ),
    unavailable: false,
    unreachableNote: null,
    host: { target: localScope.target, followsWorkspace: false },
    refresh,
    refreshAfterWrite
  }
  const { rerender } = render(
    <TooltipProvider>
      <BitbucketIntegrationCard
        hostScope={localScope}
        pickedPreflight={{
          ...baseCard,
          unavailable: true,
          unreachableNote: "Couldn't reach Local."
        }}
      />
    </TooltipProvider>
  )
  await screen.findByText("Couldn't reach Local.")

  rerender(
    <TooltipProvider>
      <BitbucketIntegrationCard hostScope={localScope} pickedPreflight={baseCard} />
    </TooltipProvider>
  )
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Bitbucket' }))
  })
  expect(localDisconnect).toHaveBeenCalledTimes(1)
  expect(refreshAfterWrite).toHaveBeenCalledTimes(1)
  expect(refresh).not.toHaveBeenCalled()
})

it('refreshes the current store preflight when handoff happens mid-disconnect', async () => {
  seedStore(true)
  const storeRefresh = vi.fn(async () => {})
  useAppStore.setState({ refreshPreflightStatus: storeRefresh })
  let finishDisconnect!: () => void
  window.api = {
    ...originalApi,
    bitbucket: {
      status: async () => ({
        configured: true,
        source: 'stored',
        account: 'local-account',
        authMode: 'token',
        email: null,
        baseUrl: null
      }),
      connect: async () => ({ ok: true as const, account: null }),
      disconnect: async () => {
        await new Promise<void>((resolve) => {
          finishDisconnect = resolve
        })
      }
    }
  }
  const localScope: SettingsHostScope = { target: { kind: 'local' }, available: true }
  const pickedRefreshAfterWrite = vi.fn()
  const pickedCard: PreflightCardStatuses = {
    statuses: getPreflightIntegrationStatuses(
      {
        git: { installed: true },
        gh: { installed: false, authenticated: false },
        bitbucket: { configured: true, authenticated: true, account: 'local-account' }
      },
      new Set()
    ),
    unavailable: false,
    unreachableNote: null,
    host: { target: localScope.target, followsWorkspace: false },
    refresh: vi.fn(),
    refreshAfterWrite: pickedRefreshAfterWrite
  }
  const { rerender } = render(
    <TooltipProvider>
      <BitbucketIntegrationCard hostScope={localScope} pickedPreflight={pickedCard} />
    </TooltipProvider>
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Bitbucket' }))
  seedStore(false)
  useAppStore.setState({ refreshPreflightStatus: storeRefresh })
  rerender(
    <TooltipProvider>
      <BitbucketIntegrationCard hostScope={localScope} />
    </TooltipProvider>
  )
  await act(async () => {
    finishDisconnect()
  })
  await waitFor(() => expect(storeRefresh).toHaveBeenCalledTimes(1))
  expect(pickedRefreshAfterWrite).not.toHaveBeenCalled()
})

it('ignores stale picked preflight recheck callbacks after switching hosts', async () => {
  const localCheck = vi.fn(async () => ({
    git: { installed: true },
    gh: { installed: true, authenticated: true },
    bitbucket: { configured: true, authenticated: true, account: 'account-local' }
  }))
  window.api = {
    ...originalApi,
    preflight: { ...originalApi?.preflight, check: localCheck }
  }
  call.mockImplementation(async (target, method) => {
    if (method === 'preflight.check') {
      const id =
        typeof target === 'object' && target !== null && 'environmentId' in target
          ? String(target.environmentId)
          : 'unknown'
      return {
        git: { installed: true },
        gh: { installed: true, authenticated: true },
        bitbucket: { configured: true, authenticated: true, account: `account-${id}` }
      }
    }
    throw new Error(method)
  })
  let latest: PreflightCardStatuses | undefined
  function Harness({ hostScope }: { hostScope: SettingsHostScope }): null {
    latest = usePickedPreflightCardStatuses(hostScope)
    return null
  }
  const hostA: SettingsHostScope = { target: { kind: 'local' }, available: true }
  const hostB: SettingsHostScope = {
    target: { kind: 'environment', environmentId },
    available: true
  }
  const { rerender } = render(<Harness hostScope={hostA} />)
  await waitFor(() => expect(latest?.statuses.bitbucketAccount).toBe('account-local'))
  const staleRefresh = latest!.refresh

  rerender(<Harness hostScope={hostB} />)
  await waitFor(() => expect(latest?.statuses.bitbucketAccount).toBe(`account-${environmentId}`))
  const localCallsBefore = localCheck.mock.calls.length
  const remoteCallsBefore = call.mock.calls.length

  act(() => staleRefresh())
  expect(localCheck.mock.calls.length).toBe(localCallsBefore)
  expect(call.mock.calls.length).toBe(remoteCallsBefore)
  expect(latest?.statuses.bitbucketAccount).toBe(`account-${environmentId}`)
})

it('reads and writes the picked server instead of the local default host across review cards', async () => {
  seedStore(false)
  const localBitbucketStatus = vi.fn(async () => ({
    configured: true,
    source: 'stored' as const,
    account: 'local-account',
    authMode: 'token' as const,
    email: null,
    baseUrl: null
  }))
  const localBitbucketConnect = vi.fn(async () => ({ ok: true as const, account: 'local-account' }))
  const localBitbucketDisconnect = vi.fn(async () => {})
  const localUpdateSettings = vi.fn(async () => {})
  window.api = {
    ...originalApi,
    bitbucket: {
      status: localBitbucketStatus,
      connect: localBitbucketConnect,
      disconnect: localBitbucketDisconnect
    }
  }
  useAppStore.setState({ updateSettingsOrThrow: localUpdateSettings })
  replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision: 11 }])

  call.mockImplementation(async (_, method, params) => {
    if (method === 'preflight.check') {
      return {
        git: { installed: true },
        gh: { installed: true, authenticated: true },
        glab: { installed: true, authenticated: true },
        bitbucket: { configured: true, authenticated: true, account: 'picked-bb-account' },
        azureDevOps: { configured: true, authenticated: true, account: 'picked-ado-account' },
        gitea: { configured: false, authenticated: false }
      }
    }
    if (method === 'settings.get') {
      return {
        settings: {
          hostSettingWrites: ['bitbucket', 'giteaApiBaseUrl'],
          giteaApiBaseUrl: 'https://git.initial.example'
        }
      }
    }
    if (method === 'settings.update') {
      const giteaApiBaseUrl =
        typeof params === 'object' &&
        params !== null &&
        'giteaApiBaseUrl' in params &&
        typeof params.giteaApiBaseUrl === 'string'
          ? params.giteaApiBaseUrl
          : null
      return {
        settings: {
          hostSettingWrites: ['bitbucket', 'giteaApiBaseUrl'],
          giteaApiBaseUrl
        }
      }
    }
    if (method === 'bitbucket.status') {
      return {
        configured: true,
        source: 'stored',
        account: 'picked-bb-account',
        authMode: 'token',
        email: null,
        baseUrl: null
      }
    }
    if (method === 'bitbucket.connect') {
      return { ok: true, account: 'picked-bb-account' }
    }
    if (method === 'bitbucket.disconnect') {
      return { ok: true }
    }
    throw new Error(method)
  })

  render(
    <TooltipProvider>
      <IntegrationsPane hostScope={scope} />
    </TooltipProvider>
  )

  await screen.findByText('picked-bb-account · Pull requests and build statuses')
  await screen.findByText('picked-ado-account · Pull requests and build statuses')
  expect(screen.queryByText(/store-account/)).toBeNull()
  expect(call).toHaveBeenCalledWith(
    scope.target,
    'preflight.check',
    { force: false },
    { signal: expect.any(AbortSignal), timeoutMs: 15_000 }
  )
  expect(call).toHaveBeenCalledWith(
    scope.target,
    'bitbucket.status',
    undefined,
    expect.objectContaining({ timeoutMs: 15_000 })
  )

  const bitbucket = document.getElementById('integrations-bitbucket')!
  fireEvent.click(within(bitbucket).getByRole('button', { name: /Bitbucket/ }))
  fireEvent.click(await within(bitbucket).findByRole('button', { name: 'Edit credentials' }))
  fireEvent.change(await screen.findByPlaceholderText(/token/i), {
    target: { value: 'picked-token' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(call).toHaveBeenCalledWith(
    scope.target,
    'bitbucket.connect',
    expect.objectContaining({ accessToken: 'picked-token' }),
    { timeoutMs: 30_000, expectedEnvironmentPairingRevision: 11 }
  )
  await act(async () => {
    fireEvent.click(within(bitbucket).getByRole('button', { name: 'Disconnect Bitbucket' }))
  })
  expect(call).toHaveBeenCalledWith(scope.target, 'bitbucket.disconnect', undefined, {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision: 11
  })

  const gitea = document.getElementById('integrations-gitea')!
  fireEvent.click(within(gitea).getByRole('button', { name: /Gitea/ }))
  const giteaInput = await within(gitea).findByLabelText('Gitea server URL')
  await waitFor(() => expect(giteaInput).toHaveProperty('value', 'https://git.initial.example'))
  fireEvent.change(giteaInput, { target: { value: 'https://git.picked.example' } })
  fireEvent.click(within(gitea).getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      scope.target,
      'settings.update',
      { giteaApiBaseUrl: 'https://git.picked.example' },
      expect.objectContaining({ expectedEnvironmentPairingRevision: 11 })
    )
  )

  expect(localBitbucketStatus).not.toHaveBeenCalled()
  expect(localBitbucketConnect).not.toHaveBeenCalled()
  expect(localBitbucketDisconnect).not.toHaveBeenCalled()
  expect(localUpdateSettings).not.toHaveBeenCalled()
})

it('invalidates the GitCode connection result when a paired host re-pairs with the same id', async () => {
  seedStore(true)
  let account = 'first-pairing-user'
  call.mockImplementation(async (_, method) => {
    if (method === 'gitcode.testConnection') {
      return { account, access: 'ok' }
    }
    throw new Error(method)
  })
  const publish = (pairingRevision: number) =>
    replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision }])
  publish(1)

  render(
    <TooltipProvider>
      <GitCodeIntegrationCard hostScope={scope} />
    </TooltipProvider>
  )
  await screen.findByText(/first-pairing-user/)

  account = 'second-pairing-user'
  act(() => publish(2))
  await screen.findByText(/second-pairing-user/)
  expect(screen.queryByText(/first-pairing-user/)).toBeNull()
})
