// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { AccountsPane } from './AccountsPane'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState({ settingsSearchQuery: '' })
})

it.each(['Claude', 'Codex', 'Antigravity'])(
  'shows %s reorder controls only with automatic switching on',
  async (provider) => {
    const accounts = ['first', 'second'].map((id) => ({
      id,
      email: `${id}@example.test`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
    useAppStore.setState({ settingsSearchQuery: provider })
    vi.stubGlobal('api', {
      claudeAccounts: {
        list: async () => ({
          accounts: accounts.map((account) => ({
            ...account,
            authMethod: 'subscription-oauth',
            managedAuthRuntime: 'host'
          })),
          activeAccountId: null
        })
      },
      codexAccounts: {
        getPendingLoginUrl: async () => null,
        onPendingLoginUrlChanged: () => () => {},
        list: async () => ({
          accounts: accounts.map((account) => ({ ...account, managedHomeRuntime: 'host' })),
          activeAccountId: null
        })
      },
      codexConfigSync: { status: async () => ({ state: 'idle' }) },
      runtime: {
        call: async ({ method }: { method: string }) => {
          if (method !== 'accounts.antigravityList') {
            throw new Error(`Unexpected runtime call: ${method}`)
          }
          return {
            ok: true,
            result: {
              accounts: accounts.toReversed().map((account) => ({
                ...account,
                authMethod: 'consumer',
                subject: account.id
              })),
              activeAccountId: null,
              selectedAccountId: null,
              currentAccount: null,
              agyInstalled: false
            }
          }
        },
        subscribe: async () => ({ unsubscribe: () => {} })
      }
    })
    const settings: GlobalSettings = {
      ...getDefaultSettings('/fixture'),
      automaticAccountSwitching: false,
      providerAccountOrder: { claude: ['second', 'first'], codex: ['second', 'first'] }
    }
    const pane = (value: GlobalSettings) => (
      <TooltipProvider>
        <AccountsPane
          settings={value}
          updateSettings={() => {}}
          updateSettingsOrThrow={() => {}}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </TooltipProvider>
    )
    const grips = () => screen.queryAllByRole('button', { name: /^Reorder / })
    const pauseButtons = () =>
      screen.queryAllByRole('button', {
        name: /^(Pause account from|Resume account for) auto switching$/
      })
    const { rerender } = render(pane(settings))
    await screen.findByText('second@example.test')
    expect(grips()).toHaveLength(0)
    expect(pauseButtons()).toHaveLength(0)

    const enabled = { ...settings, automaticAccountSwitching: true }
    rerender(pane(enabled))
    expect(grips()).toHaveLength(2)
    expect(pauseButtons()).toHaveLength(2)

    rerender(pane({ ...enabled, automaticAccountSwitching: false }))
    expect(grips()).toHaveLength(0)
    expect(pauseButtons()).toHaveLength(0)
  }
)

it.each([
  {
    label: 'older host with experiment off',
    remoteSettings: { experimentalAccountSwitching: false, automaticAccountSwitching: null },
    expectedSwitch: 'hidden' as const,
    expectedGrips: 0
  },
  {
    label: 'upgraded host with automatic switching off',
    remoteSettings: { experimentalAccountSwitching: false, automaticAccountSwitching: false },
    expectedSwitch: 'off' as const,
    expectedGrips: 0
  },
  {
    label: 'upgraded host with automatic switching on',
    remoteSettings: { experimentalAccountSwitching: true, automaticAccountSwitching: true },
    expectedSwitch: 'on' as const,
    expectedGrips: 2
  }
])(
  'remote $label renders expected automatic switching and reorder controls',
  async ({ label, remoteSettings, expectedSwitch, expectedGrips }) => {
    const accounts = ['first', 'second'].map((id) => ({
      id,
      email: `${id}@example.test`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
    useAppStore.setState({ settingsSearchQuery: 'accounts' })
    const snapshot = {
      claude: {
        accounts: accounts.map((account) => ({
          ...account,
          authMethod: 'subscription-oauth',
          managedAuthRuntime: 'host'
        })),
        activeAccountId: null
      },
      codex: { accounts: [], activeAccountId: null },
      rateLimits: {
        claude: null,
        codex: null,
        inactiveClaudeAccounts: [],
        inactiveCodexAccounts: []
      }
    }
    const call = async ({ method }: { method: string }) => {
      if (method === 'status.get') {
        return {
          ok: true,
          result: {
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: 1,
            capabilities: []
          }
        }
      }
      if (method === 'settings.get') {
        return {
          ok: true,
          result: {
            settings: {
              ...remoteSettings,
              providerAccountOrder: { claude: ['second', 'first'] }
            }
          }
        }
      }
      if (method === 'accounts.list') {
        return { ok: true, result: snapshot }
      }
      if (method === 'accounts.antigravityList') {
        return {
          ok: true,
          result: {
            accounts: [],
            activeAccountId: null,
            selectedAccountId: null,
            currentAccount: null,
            agyInstalled: false
          }
        }
      }
      return { ok: true, result: {} }
    }
    vi.stubGlobal('api', {
      claudeAccounts: { list: async () => ({ accounts: [], activeAccountId: null }) },
      codexAccounts: {
        getPendingLoginUrl: async () => null,
        onPendingLoginUrlChanged: () => () => {},
        list: async () => ({ accounts: [], activeAccountId: null })
      },
      codexConfigSync: { status: async () => ({ state: 'idle' }) },
      opencodeGoCredentials: { getStatus: async () => ({ configured: false }) },
      minimaxCredentials: { getStatus: async () => ({ configured: false }) },
      zcodePlanCredentials: { getStatus: async () => ({ configured: false }) },
      deepseekCredentials: { getStatus: async () => ({ configured: false }) },
      runtime: { call, subscribe: async () => ({ unsubscribe: () => {} }) },
      runtimeEnvironments: {
        call,
        cancelSubscription: async () => {},
        subscribe: async (
          request: { method: string },
          callbacks: { onResponse?: (response: unknown) => void }
        ) => {
          const response =
            request.method === 'accounts.subscribe'
              ? { ok: true, result: { type: 'ready', subscriptionId: 'sub-1', snapshot } }
              : await call(request)
          queueMicrotask(() => callbacks.onResponse?.(response))
          return { ok: true, subscriptionId: 'sub-1', unsubscribe: () => {} }
        }
      }
    })
    const environmentId = `env-${label.replace(/\s+/g, '-')}`
    render(
      <TooltipProvider>
        <AccountsPane
          settings={getDefaultSettings('/fixture')}
          updateSettings={() => {}}
          updateSettingsOrThrow={() => {}}
          hostScope={{ target: { kind: 'environment', environmentId }, available: true }}
        />
      </TooltipProvider>
    )
    await screen.findByText('second@example.test')
    if (expectedSwitch === 'hidden') {
      expect(screen.queryByRole('switch', { name: 'Switch accounts automatically' })).toBeNull()
    } else {
      const toggle = await screen.findByRole('switch', { name: 'Switch accounts automatically' })
      expect(toggle.getAttribute('aria-checked')).toBe(expectedSwitch === 'on' ? 'true' : 'false')
    }
    expect(screen.queryAllByRole('button', { name: /^Reorder / })).toHaveLength(expectedGrips)
    // Older hosts omit pausedAccounts from hostSettingWrites so the pause control stays hidden.
    expect(
      screen.queryAllByRole('button', {
        name: /^(Pause account from|Resume account for) auto switching$/
      })
    ).toHaveLength(0)
  }
)

it('allows manually selecting a paused account without resuming it', async () => {
  const select = vi.fn(async ({ accountId }: { accountId: string }) => ({
    accounts: [
      {
        id: 'first',
        email: 'first@example.test',
        authMethod: 'subscription-oauth',
        managedAuthRuntime: 'host',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ],
    activeAccountId: accountId
  }))
  const updateSettingsOrThrow = vi.fn()
  const settings: GlobalSettings = {
    ...getDefaultSettings('/fixture'),
    automaticAccountSwitching: true,
    pausedAccounts: { claude: ['first'] }
  }
  useAppStore.setState({ settingsSearchQuery: 'Claude' })
  vi.stubGlobal('api', {
    claudeAccounts: {
      list: async () => ({
        accounts: [
          {
            id: 'first',
            email: 'first@example.test',
            authMethod: 'subscription-oauth',
            managedAuthRuntime: 'host',
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ],
        activeAccountId: null
      }),
      select
    },
    codexAccounts: {
      getPendingLoginUrl: async () => null,
      onPendingLoginUrlChanged: () => () => {},
      list: async () => ({ accounts: [], activeAccountId: null })
    },
    codexConfigSync: { status: async () => ({ state: 'idle' }) },
    settings: { get: async () => settings },
    runtimeEnvironments: { list: async () => [] },
    runtime: {
      call: async () => ({ ok: true, result: { accounts: [], activeAccountId: null } }),
      subscribe: async () => ({ unsubscribe: () => {} })
    }
  })
  render(
    <TooltipProvider>
      <AccountsPane
        settings={settings}
        updateSettings={() => {}}
        updateSettingsOrThrow={updateSettingsOrThrow}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
      />
    </TooltipProvider>
  )
  const cardButton = (await screen.findByText('first@example.test')).closest('button')!
  expect(screen.getByRole('button', { name: 'Resume account for auto switching' })).toBeTruthy()
  fireEvent.click(cardButton)
  await screen.findByText('Active')
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'first' }))
  expect(screen.getByRole('button', { name: 'Resume account for auto switching' })).toBeTruthy()
  expect(updateSettingsOrThrow).not.toHaveBeenCalled()
})

it('refreshes remote pausedAccounts with a single settings.get on stream ready or combined switch event', async () => {
  const environmentId = 'env-paused-resync'
  const accounts = ['first', 'second'].map((id) => ({
    id,
    email: `${id}@example.test`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  useAppStore.setState({ settingsSearchQuery: 'accounts' })
  const snapshot = {
    claude: {
      accounts: accounts.map((account) => ({
        ...account,
        authMethod: 'subscription-oauth',
        managedAuthRuntime: 'host'
      })),
      activeAccountId: null
    },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  }
  let remotePaused: string[] = []
  let settingsGetCalls = 0
  const call = async ({ method }: { method: string }) => {
    if (method === 'status.get') {
      return {
        ok: true,
        result: {
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: 1,
          capabilities: []
        }
      }
    }
    if (method === 'settings.get') {
      settingsGetCalls += 1
      return {
        ok: true,
        result: {
          settings: {
            automaticAccountSwitching: true,
            providerAccountOrder: { claude: ['first', 'second'] },
            pausedAccounts: { claude: remotePaused },
            hostSettingWrites: [
              'automaticAccountSwitching',
              'providerAccountOrder',
              'pausedAccounts'
            ]
          }
        }
      }
    }
    if (method === 'accounts.list') {
      return { ok: true, result: snapshot }
    }
    if (method === 'accounts.antigravityList') {
      return {
        ok: true,
        result: {
          accounts: [],
          activeAccountId: null,
          selectedAccountId: null,
          currentAccount: null,
          agyInstalled: false
        }
      }
    }
    return { ok: true, result: {} }
  }
  vi.stubGlobal('api', {
    claudeAccounts: { list: async () => ({ accounts: [], activeAccountId: null }) },
    codexAccounts: {
      getPendingLoginUrl: async () => null,
      onPendingLoginUrlChanged: () => () => {},
      list: async () => ({ accounts: [], activeAccountId: null })
    },
    codexConfigSync: { status: async () => ({ state: 'idle' }) },
    opencodeGoCredentials: { getStatus: async () => ({ configured: false }) },
    minimaxCredentials: { getStatus: async () => ({ configured: false }) },
    zcodePlanCredentials: { getStatus: async () => ({ configured: false }) },
    deepseekCredentials: { getStatus: async () => ({ configured: false }) },
    runtime: { call, subscribe: async () => ({ unsubscribe: () => {} }) },
    runtimeEnvironments: {
      call,
      cancelSubscription: async () => {},
      subscribe: async (
        request: { method: string },
        callbacks: { onResponse?: (response: unknown) => void }
      ) => {
        const response =
          request.method === 'accounts.subscribe'
            ? { ok: true, result: { type: 'ready', subscriptionId: 'sub-2', snapshot } }
            : await call(request)
        queueMicrotask(() => callbacks.onResponse?.(response))
        return { ok: true, subscriptionId: 'sub-2', unsubscribe: () => {} }
      }
    }
  })
  render(
    <TooltipProvider>
      <AccountsPane
        settings={getDefaultSettings('/fixture')}
        updateSettings={() => {}}
        updateSettingsOrThrow={() => {}}
        hostScope={{ target: { kind: 'environment', environmentId }, available: true }}
      />
    </TooltipProvider>
  )
  await screen.findByText('first@example.test')
  expect(
    await screen.findAllByRole('button', { name: 'Pause account from auto switching' })
  ).toHaveLength(2)

  // Another desktop pauses 'second' during a gap; stream ready or combined settingsChanged emits one event.
  const callsBeforeEvent = settingsGetCalls
  remotePaused = ['second']
  window.dispatchEvent(
    new CustomEvent('orca:automatic-account-switch-changed', {
      detail: { hostId: toRuntimeExecutionHostId(environmentId) }
    })
  )
  expect(
    await screen.findByRole('button', { name: 'Resume account for auto switching' })
  ).toBeTruthy()
  expect(settingsGetCalls - callsBeforeEvent).toBe(1)
})
