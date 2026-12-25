// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import en from '@/i18n/locales/en.json'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { AccountsPane } from './AccountsPane'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState({ settingsSearchQuery: '' })
})

const PAUSE_LABEL = en.accounts.pause.pause
const RESUME_LABEL = en.accounts.pause.resume
const isPauseOrResumeLabel = (name: string): boolean =>
  name === PAUSE_LABEL || name === RESUME_LABEL

async function openMoreMenu(label: string): Promise<void> {
  const trigger = await screen.findByRole('button', { name: `More actions for ${label}` })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  await screen.findByRole('menu')
}

function closeMenu(): void {
  const menu = screen.queryByRole('menu')
  if (menu) {
    fireEvent.keyDown(menu, { key: 'Escape' })
  }
}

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
      bf16Credentials: { getStatus: async () => ({ configured: false }) },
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
    await openMoreMenu('second@example.test')
    expect(screen.queryAllByRole('menuitem', { name: isPauseOrResumeLabel })).toHaveLength(0)
    closeMenu()
  }
)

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
    bf16Credentials: { getStatus: async () => ({ configured: false }) },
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
  await screen.findByRole('switch', { name: 'Switch accounts automatically' })
  await screen.findByText('first@example.test')
  await openMoreMenu('second@example.test')
  expect(await screen.findByRole('menuitem', { name: PAUSE_LABEL })).toBeTruthy()
  closeMenu()

  // Another desktop pauses 'second' during a gap; stream ready or combined settingsChanged emits one event.
  const callsBeforeEvent = settingsGetCalls
  remotePaused = ['second']
  window.dispatchEvent(
    new CustomEvent('orca:automatic-account-switch-changed', {
      detail: { hostId: toRuntimeExecutionHostId(environmentId) }
    })
  )
  await waitFor(() => expect(settingsGetCalls - callsBeforeEvent).toBe(1))
  await openMoreMenu('second@example.test')
  expect(await screen.findByRole('menuitem', { name: RESUME_LABEL })).toBeTruthy()
  closeMenu()
})
