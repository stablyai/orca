// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { loadWindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import {
  applyOwnerAccountsSnapshot,
  currentOwnerAccountsStream,
  currentOwnerRefreshSnapshot,
  readOwnerAccounts,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY,
  CLAUDE_RESET_GRANT_RUNTIME_CAPABILITY,
  CODEX_RESET_CREDIT_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { StatusBarUsageArea } from './StatusBarUsageArea'
import { useStatusBarController } from './composition/use-status-bar-controller'
import { useAccountOwnerUsage } from './usage/use-owner-usage-rate-limits'
import { ClaudeSwitcherMenu } from './accounts/ClaudeSwitcherMenu'
import { AntigravityChatSwitcherMenu } from './accounts/AntigravityChatSwitcherMenu'

const providers = ['claude', 'codex', 'antigravity'] as const
const pausedAccounts = { claude: ['backup'], codex: ['backup'], antigravity: ['backup'] }
const switching = { automaticAccountSwitching: true, pausedAccounts }
const expires = 2_000_000_000_000

function usage(provider: (typeof providers)[number]): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: expires, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    status: 'ok',
    error: null,
    ...(provider !== 'antigravity' && {
      rateLimitResetCredits: { availableCount: 1, nextExpiresAt: expires }
    }),
    ...(provider === 'claude' && {
      claudeResetGrants: {
        grants: [
          { id: 'grant', kind: 'session', resetsLeft: 1, endsAt: expires, clears: ['five_hour'] }
        ],
        exhausted: ['five_hour']
      }
    })
  }
}

function accounts(provider: (typeof providers)[number]) {
  return ['active', 'backup'].map((id) => ({
    id,
    email: `${provider}-${id}@example.invalid`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    subject: id,
    authMethod: 'subscription-oauth' as const
  }))
}

const snapshot: ProviderAccountsSnapshot = {
  claude: { accounts: accounts('claude'), activeAccountId: 'active' },
  codex: { accounts: accounts('codex'), activeAccountId: 'active' },
  rateLimits: createEmptyRateLimitState({
    claude: usage('claude'),
    codex: usage('codex'),
    antigravity: usage('antigravity'),
    antigravityAccounts: accounts('antigravity').map(({ id, email }) => ({
      accountId: id,
      email,
      active: id === 'active',
      rateLimits: usage('antigravity')
    }))
  })
}

const status: RuntimeStatus = {
  runtimeId: 'fixture',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  hostPlatform: 'linux',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  capabilities: [
    ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
    ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY,
    CLAUDE_RESET_GRANT_RUNTIME_CAPABILITY,
    CODEX_RESET_CREDIT_RUNTIME_CAPABILITY
  ]
}

function response(result: unknown) {
  return { ok: true as const, id: 'fixture', _meta: { runtimeId: status.runtimeId }, result }
}

function bridge() {
  const calls: string[] = []
  const subscriptions: string[] = []
  const releases: string[] = []
  const ownerStreams: Parameters<Window['api']['runtimeEnvironments']['subscribe']>[1][] = []
  const loginStreams: typeof ownerStreams = []
  const direct = vi.fn(async () => ({ accounts: [], activeAccountId: null }))
  const call = async ({ method }: { method: string }) => {
    calls.push(method)
    switch (method) {
      case 'accounts.antigravityList':
        return response({
          accounts: accounts('antigravity'),
          currentAccount: null,
          activeAccountId: 'active',
          selectedAccountId: 'active'
        })
      case 'status.get':
        return response(status)
      case 'host.wsl.listDistros':
        return response([])
      case 'host.wsl.isAvailable':
      case 'host.pwsh.isAvailable':
      case 'host.gitBash.isAvailable':
        return response(false)
      default:
        return response({})
    }
  }
  const subscribe: Window['api']['runtimeEnvironments']['subscribe'] = async (
    { method },
    handlers
  ) => {
    subscriptions.push(method)
    if (method === 'accounts.subscribe') {
      ownerStreams.push(handlers)
    }
    if (method === 'accounts.antigravityLoginSubscribe') {
      loginStreams.push(handlers)
      handlers.onResponse(response({ loginRevision: 1 }))
    }
    return { unsubscribe: () => releases.push(method), sendBinary: () => true }
  }
  Object.assign(window, {
    api: {
      runtimeEnvironments: { call, subscribe },
      claudeAccounts: { list: direct },
      codexAccounts: { list: direct },
      antigravityAccounts: { list: direct },
      rateLimits: {
        refreshOnOwnerReturn: direct,
        readUsageForRuntimeTarget: async () => null
      }
    }
  })
  return { calls, subscriptions, releases, ownerStreams, loginStreams, direct }
}

afterEach(() => {
  cleanup()
  clearRuntimeCompatibilityCache()
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function StatusBar() {
  const controller = useStatusBarController(false)
  return controller && <StatusBarUsageArea controller={controller} />
}

function press(element: Element, key: string) {
  fireEvent.keyDown(element, { key })
}

function ready(pause?: unknown) {
  return response({ type: 'ready', rosterRevision: 1, snapshot, switching: pause })
}

it.each([
  [false, false, false],
  [true, false, false],
  [false, true, false],
  [true, true, false],
  [false, false, true]
])(
  'shares the usage menu stream across 30 opens (enabled=%s, ready pending=%s, expired capability=%s)',
  async (enabled, pending, expired) => {
    const environmentId = `opens-${enabled}-${pending}-${expired}`
    const target = { kind: 'environment' as const, environmentId }
    const transport = bridge()
    useAppStore.setState({
      settings: { ...getDefaultSettings('/fixture'), machineName: 'Fixture', pausedAccounts },
      usageMachine: toRuntimeExecutionHostId(environmentId),
      statusBarVisible: true,
      statusBarItems: [...providers],
      ensureDetectedAgents: async () => [],
      recordFeatureInteraction: async () => {},
      runtimeEnvironments: [
        {
          id: environmentId,
          name: 'Paired fixture',
          runtimeId: status.runtimeId,
          endpoints: [],
          preferredEndpointId: 'fixture',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null
        }
      ]
    })
    markRuntimeEnvironmentCompatible(environmentId, status)
    await loadWindowsTerminalCapabilities({ target })
    if (pending) {
      const release = subscribeOwnerAccounts(environmentId, () => {})
      transport.ownerStreams[0].onResponse(ready(enabled ? switching : undefined))
      await Promise.resolve()
      release()
    }
    if (expired) {
      const entry = runtimeCompatibilityChecks.get(environmentId)!
      entry.statusCheckedAt = 0
      entry.statusObservedAt = 0
    }
    const measured = bridge()
    render(
      <TooltipProvider>
        <StatusBar />
      </TooltipProvider>
    )
    expect(measured.ownerStreams).toHaveLength(1)
    if (!pending) {
      await act(async () =>
        measured.ownerStreams[0].onResponse(ready(enabled ? switching : undefined))
      )
    }

    const user = userEvent.setup()
    for (const provider of providers) {
      const name = new RegExp(provider, 'i')
      for (let cycle = 0; cycle < 10; cycle++) {
        const parent = screen.getByRole('button', { name: 'Usage' })
        await user.click(parent)
        expect(parent.getAttribute('aria-expanded'), `${provider} open ${cycle + 1}`).toBe('true')
        // The first open loads the panel lazily, before its menu items exist.
        if (provider === providers[0] && cycle === 0) {
          await act(() => vi.dynamicImportSettled())
        }
        const trigger = (await screen.findAllByRole('menuitem', { name })).find((item) =>
          item.hasAttribute('aria-haspopup')
        )
        expect(trigger).toBeDefined()
        await act(async () => {
          trigger!.focus()
          press(trigger!, 'ArrowRight')
        })
        if (provider === 'antigravity' && cycle === 0) {
          await act(async () =>
            measured.loginStreams.at(-1)?.onResponse(response({ loginRevision: 2 }))
          )
        }
        const row = screen.getByRole('menuitem', { name: new RegExp(`${provider}-backup`) })
        await act(async () => row.focus())
        expect(document.activeElement).toBe(row)
        expect(row.getAttribute('aria-disabled')).toBeNull()
        if (enabled && !pending) {
          expect(within(row).getByRole('img', { name: 'Paused' })).toBeDefined()
          expect(screen.getByRole('tooltip').textContent).toBe('Paused from automatic switching')
          await act(async () => press(row, 'Escape'))
          expect(screen.queryByRole('tooltip')).toBeNull()
          expect(document.activeElement).toBe(row)
        } else {
          expect(within(row).queryByRole('img', { name: 'Paused' })).toBeNull()
        }
        await act(async () =>
          press(row, enabled && !pending && cycle === 0 ? 'Escape' : 'ArrowLeft')
        )
        expect(
          screen.queryByRole('menuitem', { name: new RegExp(`${provider}-backup`) })
        ).toBeNull()
        await act(async () => {
          if (parent.getAttribute('aria-expanded') === 'true') {
            press(trigger!, 'Escape')
          }
          // Radix disposes the closing focus scope on the next event-loop turn.
          await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(parent.getAttribute('aria-expanded')).toBe('false')
      }
    }
    // Existing Antigravity follows relist on open and login changes. One extra login event arrives above.
    const loginFollows = Array(10).fill('accounts.antigravityLoginSubscribe')
    expect(measured.calls).not.toContain('settings.get')
    expect(measured.calls.filter((method) => method !== 'accounts.antigravityList')).toEqual(
      expired ? ['status.get'] : []
    )
    expect(measured.calls.filter((method) => method === 'accounts.antigravityList')).toHaveLength(
      21
    )
    expect(measured.subscriptions).toEqual(['accounts.subscribe', ...loginFollows])
    expect(measured.releases).toEqual(loginFollows)
    if (pending) {
      await act(async () =>
        measured.ownerStreams[0].onResponse(ready(enabled ? switching : undefined))
      )
      expect(readOwnerAccounts(environmentId)?.pausedAccounts?.codex).toEqual(
        enabled ? new Set(['backup']) : undefined
      )
    }
    expect(measured.direct).not.toHaveBeenCalled()
    cleanup()
    expect(measured.releases.filter((method) => method === 'accounts.subscribe')).toEqual([
      'accounts.subscribe'
    ])
  },
  20_000
)

it('publishes the live owner lookup atomically and drops it across stale connections', async () => {
  vi.useFakeTimers()
  const transport = bridge()
  const host = 'owner-a'
  const releaseFirst = subscribeOwnerAccounts(host, () => {})
  const releaseSecond = subscribeOwnerAccounts(host, () => {})
  await Promise.resolve()
  const [initial] = transport.ownerStreams
  initial.onResponse(response({ type: 'snapshot', snapshot }))
  initial.onResponse(response({ type: 'switching', switching }))
  expect(readOwnerAccounts(host)?.pausedAccounts).toBeUndefined()
  initial.onResponse(ready(switching))
  expect(readOwnerAccounts(host)).toMatchObject({
    snapshot,
    failure: null,
    pausedAccounts: { codex: new Set(['backup']) }
  })
  const beforePause = currentOwnerAccountsStream(host)
  const replacement = { ...switching, pausedAccounts: { codex: ['active'] } }
  initial.onResponse(response({ type: 'switching', switching: replacement }))
  const backup = { ...snapshot, codex: { ...snapshot.codex, activeAccountId: 'backup' } }
  applyOwnerAccountsSnapshot(host, backup, beforePause)
  expect(readOwnerAccounts(host)).toMatchObject({
    snapshot: backup,
    failure: null,
    pausedAccounts: { codex: new Set(['active']) }
  })
  initial.onResponse(response({ type: 'switching', switching: null }))
  expect(readOwnerAccounts(host)?.pausedAccounts).toBeUndefined()
  initial.onResponse(response({ type: 'switching', switching }))
  const lookup = readOwnerAccounts(host)?.pausedAccounts
  initial.onResponse(
    response({ type: 'switching', switching: { ...switching, pausedAccounts: false } })
  )
  expect(readOwnerAccounts(host)?.pausedAccounts).toBe(lookup)
  const token = currentOwnerAccountsStream(host)
  initial.onResponse(
    response({
      type: 'usageDelta',
      rosterRevision: 1,
      updates: [
        { provider: 'codex', accountId: null, rateLimits: usage('codex'), isFetching: false }
      ]
    })
  )
  applyOwnerAccountsSnapshot(host, backup, token)
  expect(readOwnerAccounts(host)?.snapshot?.codex.activeAccountId).toBe('active')
  const beforeSnapshot = currentOwnerAccountsStream(host)
  initial.onResponse(response({ type: 'snapshot', rosterRevision: 2, snapshot }))
  applyOwnerAccountsSnapshot(host, backup, beforeSnapshot)
  expect(currentOwnerRefreshSnapshot(host, beforeSnapshot)).toEqual(snapshot)
  expect(readOwnerAccounts(host)).toMatchObject({ snapshot, failure: null, pausedAccounts: lookup })
  const lost = { code: 'connection_closed', message: 'Recoverable transport loss' }
  const beforeLoss = currentOwnerAccountsStream(host)
  initial.onError?.(lost)
  applyOwnerAccountsSnapshot(host, snapshot, beforeLoss)
  expect(currentOwnerRefreshSnapshot(host, beforeLoss)).toBeNull()
  expect(readOwnerAccounts(host)?.failure).toBe('unreachable')
  initial.onResponse(response({ type: 'ready', snapshot: backup, switching }))
  expect(readOwnerAccounts(host)).toMatchObject({
    snapshot: backup,
    pausedAccounts: lookup,
    failure: null
  })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(transport.ownerStreams).toHaveLength(1)
  initial.onClose?.()
  initial.onResponse(ready(switching))
  expect(readOwnerAccounts(host)?.pausedAccounts).toBeUndefined()
  initial.onResponse(response({ type: 'switching', switching }))
  expect(readOwnerAccounts(host)?.pausedAccounts).toBeUndefined()
  await vi.advanceTimersByTimeAsync(5_000)
  transport.ownerStreams[1].onResponse(ready(replacement))
  expect(currentOwnerRefreshSnapshot(host, beforeLoss)).toBeNull()
  expect(readOwnerAccounts(host)?.pausedAccounts?.codex).toEqual(new Set(['active']))
  releaseFirst()
  expect(transport.releases).toEqual(['accounts.subscribe'])
  releaseSecond()
  const releaseB = subscribeOwnerAccounts('owner-b', vi.fn())
  transport.ownerStreams[2].onResponse(ready(switching))
  const releaseA = subscribeOwnerAccounts(host, vi.fn())
  expect(readOwnerAccounts(host)).toEqual({ snapshot, failure: null })
  applyOwnerAccountsSnapshot(host, { ...snapshot, rateLimits: null }, token)
  transport.ownerStreams[1].onResponse(ready(switching))
  expect(readOwnerAccounts(host)).toEqual({ snapshot, failure: null })
  transport.ownerStreams[3].onResponse(ready())
  expect(readOwnerAccounts(host)?.pausedAccounts).toBeUndefined()
  transport.ownerStreams[3].onResponse(ready({ ...switching, pausedAccounts: { codex: [false] } }))
  expect(readOwnerAccounts(host)?.pausedAccounts).toBeUndefined()
  transport.ownerStreams[3].onResponse(ready(switching))
  transport.ownerStreams[3].onError?.(lost)
  transport.ownerStreams[3].onResponse({
    ...response(null),
    ok: false,
    error: { code: 'accounts_managed_by_desktop', message: 'Managed by desktop' }
  })
  expect(readOwnerAccounts(host)).toEqual({
    snapshot: null,
    failure: 'accounts-managed-by-desktop'
  })
  releaseA()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(readOwnerAccounts('owner-b')).toEqual({
    snapshot,
    failure: null,
    pausedAccounts: undefined
  })
  transport.ownerStreams[4].onResponse(ready(replacement))
  expect(readOwnerAccounts('owner-b')?.pausedAccounts?.codex).toEqual(new Set(['active']))
  releaseB()
  await Promise.resolve()
  expect(transport.releases).toEqual(Array(5).fill('accounts.subscribe'))
})

it('reads local pause IDs only for the enabled desktop owner', async () => {
  const transport = bridge()
  const settings = getDefaultSettings('/fixture')
  const readIds = vi.fn(() => pausedAccounts)
  const local = createEmptyRateLimitState()
  useAppStore.setState({
    settings: {
      ...settings,
      automaticAccountSwitching: false,
      get pausedAccounts() {
        return readIds()
      }
    }
  })
  const initialProps: { distro: string | null } = { distro: null }
  const { result, rerender } = renderHook(
    ({ distro }) =>
      useAccountOwnerUsage({ target: { kind: 'local' }, wslHostDistro: distro }, local),
    { initialProps }
  )
  expect(result.current.pausedAccounts).toBeUndefined()
  expect(readIds).not.toHaveBeenCalled()
  act(() =>
    useAppStore.setState({
      settings: {
        ...settings,
        automaticAccountSwitching: true,
        pausedAccounts
      }
    })
  )
  const lookup = result.current.pausedAccounts
  expect(lookup?.claude).toEqual(new Set(['backup']))
  act(() =>
    useAppStore.setState({
      settings: {
        ...settings,
        machineName: 'Fixture',
        automaticAccountSwitching: true,
        pausedAccounts
      }
    })
  )
  expect(result.current.pausedAccounts).toBe(lookup)
  await act(async () => rerender({ distro: 'Ubuntu' }))
  expect(result.current.pausedAccounts).toBeUndefined()
  expect(transport.subscriptions).toEqual([])
})

it.each([false, true])(
  'keeps cold Antigravity chat passive and uses the observed host (enabled=%s)',
  async (enabled) => {
    bridge()
    const environmentId = `chat-accounts-${enabled}`
    const target = { kind: 'environment' as const, environmentId }
    markRuntimeEnvironmentCompatible(environmentId, status)
    await loadWindowsTerminalCapabilities({ target })
    const measured = bridge()
    const chatAction = { target, canSwitch: async () => true }
    const chat = (observed: boolean) => (
      <TooltipProvider>
        {observed && <ClaudeSwitcherMenu claude={usage('claude')} chatAction={chatAction} />}
        <AntigravityChatSwitcherMenu chatAction={chatAction} />
      </TooltipProvider>
    )
    const cold = render(chat(false))
    await act(async () => {})
    cold.unmount()
    const { rerender } = render(chat(false))
    await act(async () => {})
    expect(measured.subscriptions).not.toContain('accounts.subscribe')
    expect(measured.calls).not.toContain('settings.get')

    rerender(chat(true))
    await act(async () =>
      measured.ownerStreams[0].onResponse(ready(enabled ? switching : undefined))
    )
    const [claude, antigravity] = screen.getAllByRole('button', { name: 'Switch account' })
    const user = userEvent.setup()
    for (const [trigger, provider] of [
      [claude, 'claude'],
      [antigravity, 'antigravity']
    ] as const) {
      await user.click(trigger)
      expect(trigger.getAttribute('aria-expanded'), provider).toBe('true')
      const row = screen.getByRole('menuitem', { name: new RegExp(`${provider}-backup`) })
      expect(Boolean(within(row).queryByRole('img', { name: 'Paused' }))).toBe(enabled)
      await act(async () => {
        press(row, 'Escape')
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
    expect(measured.ownerStreams).toHaveLength(1)
    expect(measured.calls).not.toContain('settings.get')
    expect(measured.direct).not.toHaveBeenCalled()
    rerender(chat(false))
    expect(measured.releases).toContain('accounts.subscribe')
  }
)
