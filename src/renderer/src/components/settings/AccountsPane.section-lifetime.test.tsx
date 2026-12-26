// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { TooltipProvider } from '../ui/tooltip'
import { AccountsPane } from './accounts/AccountsPane'
import { LOCAL_SETTINGS_HOST_SCOPE } from './host-scope/settings-host-scope'

const fake = vi.hoisted(() => ({
  query: '',
  cursorStatus: vi.fn(async () => ({
    signedIn: false,
    email: null,
    displayName: null,
    credentialSource: null,
    planType: null,
    tokenFresh: false,
    error: null
  })),
  cursorRefresh: vi.fn(async () => {}),
  cursorUsage: { updatedAt: 0 },
  status: vi.fn(async () => ({
    signedIn: false,
    email: null,
    teamId: null,
    tokenFresh: false,
    error: null
  })),
  pending: vi.fn(async () => null),
  subscribe: vi.fn(() => vi.fn()),
  refresh: vi.fn(async () => {}),
  write: vi.fn(),
  watcher: vi.fn(() => ({ close: vi.fn() })),
  grokUsage: { updatedAt: 0 }
}))
vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'en', store: { on: vi.fn() } },
  getIntlLocale: () => 'en',
  translate: (_key: string, fallback: string, values?: Record<string, string | number>) =>
    Object.entries(values ?? {}).reduce(
      (text, [key, value]) => text.replaceAll(`{{${key}}}`, String(value)),
      fallback
    )
}))
vi.mock('@/store', () => {
  const baseRateLimits = {
    claude: null,
    codex: null,
    gemini: null,
    opencodeGo: null,
    kimi: null,
    claudeTarget: { runtime: 'host', wslDistro: null },
    codexTarget: { runtime: 'host', wslDistro: null },
    minimax: null,
    antigravity: null,
    antigravityTarget: { runtime: 'host', wslDistro: null },
    antigravityAccounts: [],
    inactiveAntigravityReads: [],
    copilot: null,
    zcode: null,
    muse: null,
    deepseek: null,
    mistralVibe: null,
    ollama: null,
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: [],
    opencodeGoApiKeyConfigured: false
  }
  const rateLimits = {
    ...baseRateLimits,
    cursor: fake.cursorUsage,
    grok: fake.grokUsage
  }
  const state: Record<string, unknown> = {
    settingsSearchQuery: fake.query,
    rateLimits,
    runtimeEnvironments: [],
    agentCliUpdates: new Map(),
    usagePercentageDisplay: 'percentage',
    settings: {},
    refreshRateLimits: fake.cursorRefresh,
    refreshCursorRateLimits: fake.cursorRefresh,
    refreshGrokRateLimits: fake.refresh,
    recordFeatureInteraction: fake.write,
    fetchSettings: fake.write
  }
  const getState = (): Record<string, unknown> => {
    state.settingsSearchQuery = fake.query
    rateLimits.cursor = fake.cursorUsage
    rateLimits.grok = fake.grokUsage
    return state
  }
  const useAppStore = Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(getState()),
    {
      getState,
      getInitialState: getState,
      subscribe: () => () => {},
      subscribeKeys: () => () => {}
    }
  )
  return { useAppStore }
})
vi.mock('@/runtime/provider-accounts/observations/runtime-provider-accounts-client', () => ({
  emptyClaudeAccountsState: () => ({
    accounts: [],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: {} }
  }),
  emptyCodexAccountsState: () => ({
    accounts: [],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: {} }
  }),
  getProviderAccountsOwnerKey: (target: { kind: string; environmentId?: string }) =>
    target.environmentId ?? 'local',
  watchProviderAccounts: fake.watcher,
  selectClaudeProviderAccount: fake.write,
  selectCodexProviderAccount: fake.write,
  removeClaudeProviderAccount: fake.write,
  removeCodexProviderAccount: fake.write
}))
vi.mock('./accounts/accounts-pane-ollama-section', () => ({
  renderOllamaAccountsSection: () => null
}))
function accountsPaneElement(props: Parameters<typeof AccountsPane>[0]): ReactElement {
  return (
    <TooltipProvider>
      <AccountsPane {...props} />
    </TooltipProvider>
  )
}
beforeEach(() => {
  vi.clearAllMocks()
  fake.query = ''
  fake.grokUsage = { updatedAt: 0 }
  fake.cursorUsage = { updatedAt: 0 }
  Object.assign(window, {
    api: {
      opencodeGoCredentials: {
        getStatus: vi.fn(async () => ({ apiKeyConfigured: false })),
        saveApiKey: vi.fn(async () => ({ apiKeyConfigured: true })),
        clearApiKey: vi.fn(async () => ({ apiKeyConfigured: false }))
      },
      minimaxCredentials: {
        getStatus: vi.fn(async () => ({ cookieConfigured: false, apiKeyConfigured: false }))
      },
      zcodePlanCredentials: {
        getStatus: vi.fn(async () => ({
          apiKeyConfigured: false,
          zcodeCliConfigured: false,
          apiKeyProtection: null
        }))
      },
      ollamaCloudCredentials: {
        getStatus: vi.fn(async () => ({ apiKeyConfigured: false, apiKeyProtection: null }))
      },
      codexConfigSync: {
        status: vi.fn(async () => ({
          state: 'synced',
          reason: null,
          systemConfigPath: '/synthetic/config.toml'
        }))
      },
      codexAccounts: { getPendingLoginUrl: fake.pending, onPendingLoginUrlChanged: fake.subscribe },
      cursorAccounts: { getStatus: fake.cursorStatus },
      copilotAccounts: {
        getStatus: vi.fn(async () => ({
          signedIn: false,
          login: null,
          host: null,
          planType: null,
          source: null,
          mismatchLogin: null,
          error: null
        }))
      },
      deepseekCredentials: {
        getStatus: vi.fn(async () => ({
          apiKeyConfigured: false,
          envKeyConfigured: false,
          apiKeyProtection: null
        }))
      },
      grokAccounts: { getStatus: fake.status }
    }
  })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

it.each([false, true])(
  'retains Grok status reads with Windows account support %s',
  async (wslSupportedPlatform) => {
    const props = {
      settings: getDefaultSettings('/synthetic'),
      updateSettings: fake.write,
      updateSettingsOrThrow: fake.write,
      hostScope: LOCAL_SETTINGS_HOST_SCOPE,
      wslSupportedPlatform
    }
    const view = render(accountsPaneElement(props))
    await act(async () => {})
    const watchersAfterMount = fake.watcher.mock.calls.length
    const statusReadsAfterMount = fake.status.mock.calls.length
    for (const query of ['g', 'gr', 'gro', 'grok', '', 'g', 'gr', 'gro', 'grok']) {
      fake.query = query
      await act(async () => view.rerender(accountsPaneElement(props)))
      screen.getByText('Grok (xAI)', { exact: true })
    }
    expect(fake.watcher.mock.calls.length).toBe(watchersAfterMount)
    expect(fake.status.mock.calls.length).toBe(statusReadsAfterMount)
  }
)
it.each([false, true])(
  'retains Codex login reads with Windows account support %s',
  async (wslSupportedPlatform) => {
    const props = {
      settings: getDefaultSettings('/synthetic'),
      updateSettings: fake.write,
      updateSettingsOrThrow: fake.write,
      hostScope: LOCAL_SETTINGS_HOST_SCOPE,
      wslSupportedPlatform
    }
    const view = render(accountsPaneElement(props))
    await act(async () => {})
    const pendingReadsAfterMount = fake.pending.mock.calls.length
    const subscriptionsAfterMount = fake.subscribe.mock.calls.length
    for (const query of [
      'c',
      'co',
      'cod',
      'code',
      'codex',
      '',
      'c',
      'co',
      'cod',
      'code',
      'codex'
    ]) {
      fake.query = query
      await act(async () => view.rerender(accountsPaneElement(props)))
      screen.getByText('Codex', { exact: true })
    }
    expect(fake.pending.mock.calls.length).toBe(pendingReadsAfterMount)
    expect(fake.subscribe.mock.calls.length).toBe(subscriptionsAfterMount)
  }
)
it('preserves explicit Grok refresh and real hide/reopen status reads', async () => {
  fake.query = 'grok'
  const props = {
    settings: getDefaultSettings('/synthetic'),
    updateSettings: fake.write,
    updateSettingsOrThrow: fake.write,
    hostScope: LOCAL_SETTINGS_HOST_SCOPE
  }
  const view = render(accountsPaneElement(props))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }))
  await act(async () => {})
  expect(fake.refresh).toHaveBeenCalledTimes(1)
  expect(fake.status).toHaveBeenCalledTimes(2)
  fake.query = 'codex'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(screen.queryByText('Grok (xAI)', { exact: true })).toBeNull()
  fake.query = 'grok'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.status).toHaveBeenCalledTimes(3)
  expect(fake.write).not.toHaveBeenCalled()
})

it('keeps usage-driven Grok status refreshes while the section stays mounted', async () => {
  fake.query = 'grok'
  const props = {
    settings: getDefaultSettings('/synthetic'),
    updateSettings: fake.write,
    updateSettingsOrThrow: fake.write,
    hostScope: LOCAL_SETTINGS_HOST_SCOPE
  }
  const view = render(accountsPaneElement(props))
  await act(async () => {})
  fake.grokUsage = { updatedAt: 10 }
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.status).toHaveBeenCalledTimes(2)
  fake.query = 'gro'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.status).toHaveBeenCalledTimes(2)
  fake.grokUsage = { updatedAt: 11 }
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.status).toHaveBeenCalledTimes(3)
})

it('keeps the Codex login subscription while the settings pane stays mounted', async () => {
  const props = {
    settings: getDefaultSettings('/synthetic'),
    updateSettings: fake.write,
    updateSettingsOrThrow: fake.write,
    hostScope: LOCAL_SETTINGS_HOST_SCOPE
  }
  const view = render(accountsPaneElement(props))
  await act(async () => {})
  const unsubscribe = fake.subscribe.mock.results[0].value
  fake.query = 'codex'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(unsubscribe).not.toHaveBeenCalled()
  fake.query = 'grok'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(unsubscribe).not.toHaveBeenCalled()
  fake.query = 'codex'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.subscribe).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

it.each([false, true])(
  'retains Cursor status reads with Windows account support %s',
  async (wslSupportedPlatform) => {
    const props = {
      settings: getDefaultSettings('/synthetic'),
      updateSettings: fake.write,
      updateSettingsOrThrow: fake.write,
      hostScope: LOCAL_SETTINGS_HOST_SCOPE,
      wslSupportedPlatform
    }
    const view = render(accountsPaneElement(props))
    await act(async () => {})
    const statusReadsAfterMount = fake.cursorStatus.mock.calls.length
    for (const query of ['c', 'cu', 'cur', 'curs', 'curso', 'cursor', '', 'c', 'cu', 'cursor']) {
      fake.query = query
      await act(async () => view.rerender(accountsPaneElement(props)))
      screen.getByText('Cursor', { exact: true })
    }
    expect(fake.cursorStatus.mock.calls.length).toBe(statusReadsAfterMount)
    expect(fake.write).not.toHaveBeenCalled()
  }
)

it('keeps Cursor refresh driven by usage updates and genuine reopen', async () => {
  fake.query = 'cursor'
  const props = {
    settings: getDefaultSettings('/synthetic'),
    updateSettings: fake.write,
    updateSettingsOrThrow: fake.write,
    hostScope: LOCAL_SETTINGS_HOST_SCOPE
  }
  const view = render(accountsPaneElement(props))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }))
  await act(async () => {})
  expect(fake.cursorRefresh).toHaveBeenCalledTimes(1)
  expect(fake.cursorStatus).toHaveBeenCalledTimes(1)
  fake.cursorUsage = { updatedAt: 1 }
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.cursorStatus).toHaveBeenCalledTimes(2)
  fake.query = 'codex'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(screen.queryByText('Cursor', { exact: true })).toBeNull()
  fake.query = 'cursor'
  await act(async () => view.rerender(accountsPaneElement(props)))
  expect(fake.cursorStatus).toHaveBeenCalledTimes(3)
})
