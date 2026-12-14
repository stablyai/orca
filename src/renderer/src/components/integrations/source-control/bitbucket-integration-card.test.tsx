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

afterEach(() => {
  cleanup()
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
  await waitFor(() =>
    expect(screen.getAllByText(/Couldn't read review provider status/)).toHaveLength(5)
  )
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
  expect(screen.queryByText(/Couldn't read review provider status/)).toBeNull()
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
