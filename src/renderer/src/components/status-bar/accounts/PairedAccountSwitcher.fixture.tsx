import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ClaudeSwitcherForOwner } from './ClaudeSwitcherForOwner'
import { CodexSwitcherMenu } from './CodexSwitcherMenu'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { setRendererUiLanguage } from '@/i18n/i18n'

function fixture(
  provider: 'claude' | 'codex',
  wsl = false,
  diagnostic?: 'ready' | 'result' | 'old-host'
) {
  let calls = 0
  const usage: ProviderRateLimits = {
    provider,
    session: { usedPercent: 17, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: Date.now(),
    ...(wsl ? { rateLimitResetCredits: { availableCount: 1, nextExpiresAt: null } } : {})
  }
  const account = {
    email: 'remote@example.com',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  const claude = {
    accounts: [
      { ...account, id: 'selected', authMethod: 'subscription-oauth' as const },
      { ...account, id: 'shared-id', authMethod: 'subscription-oauth' as const },
      {
        ...account,
        id: 'wsl',
        authMethod: 'subscription-oauth' as const,
        managedAuthRuntime: 'wsl' as const,
        wslDistro: 'Ubuntu'
      }
    ],
    activeAccountId: 'selected',
    activeAccountIdsByRuntime: { host: 'selected', wsl: { Ubuntu: 'wsl' } }
  }
  const codex = {
    accounts: [
      { ...account, id: 'selected' },
      { ...account, id: 'shared-id' },
      { ...account, id: 'wsl', managedHomeRuntime: 'wsl' as const, wslDistro: 'Ubuntu' }
    ],
    activeAccountId: 'selected',
    activeAccountIdsByRuntime: { host: 'selected', wsl: { Ubuntu: 'wsl' } }
  }
  const remote = createEmptyRateLimitState({
    [provider]: usage,
    inactiveClaudeAccounts: [
      {
        accountId: 'shared-id',
        rateLimits: { ...usage, provider: 'claude' },
        updatedAt: Date.now(),
        isFetching: false
      }
    ],
    inactiveCodexAccounts: [
      {
        accountId: 'shared-id',
        rateLimits: { ...usage, provider: 'codex' },
        updatedAt: Date.now(),
        isFetching: false
      }
    ]
  })
  const ownerUsage: OwnerUsageRateLimits = {
    owner: wsl
      ? { target: { kind: 'local' }, wslHostDistro: 'Ubuntu' }
      : { target: { kind: 'environment', environmentId: 'windows' }, wslHostDistro: null },
    rateLimits: remote,
    accounts: wsl ? null : { claude, codex, rateLimits: remote },
    remoteOwner: wsl ? null : { environmentId: 'windows', label: 'Windows server' },
    refreshRemote: null
  }
  return defineFixture({
    width: 360,
    store: {
      settings: {
        ...getDefaultSettings('/fixture'),
        machineName: 'MacBook Pro',
        activeRuntimeEnvironmentId: 'other',
        ...(wsl
          ? {
              codexManagedAccounts: codex.accounts.map((a) => ({
                ...a,
                managedHomePath: `/fixture/${a.id}`
              })),
              activeCodexManagedAccountIdsByRuntime: codex.activeAccountIdsByRuntime
            }
          : {})
      },
      repos: [
        {
          id: 'remote',
          path: '/srv/app',
          displayName: 'Remote',
          executionHostId: 'runtime:windows',
          addedAt: 1,
          badgeColor: ''
        }
      ],
      activeWorktreeId: 'remote::/srv/app',
      activeGroupIdByWorktree: { 'remote::/srv/app': 'g' },
      groupsByWorktree: {
        'remote::/srv/app': [
          { id: 'g', worktreeId: 'remote::/srv/app', tabOrder: ['chat'], activeTabId: 'chat' }
        ]
      },
      unifiedTabsByWorktree: {
        'remote::/srv/app': [
          {
            id: 'chat',
            entityId: 'session',
            contentType: 'agent-session',
            worktreeId: 'remote::/srv/app',
            groupId: 'g',
            executionHostId: 'runtime:windows',
            label: 'Chat',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      activeView: 'terminal',
      runtimeEnvironmentCatalogHydrated: true,
      runtimeEnvironments: [
        {
          id: 'windows',
          name: wsl ? 'WSL Ubuntu' : 'Windows PC',
          ...(wsl
            ? {
                orcadDeployment: {
                  kind: 'wsl' as const,
                  distro: 'Ubuntu',
                  localPort: 1234,
                  remotePort: 1234
                }
              }
            : {}),
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: 'fixture',
          preferredEndpointId: 'fixture',
          endpoints: []
        }
      ],
      rateLimits: createEmptyRateLimitState({
        inactiveClaudeAccounts: [
          {
            accountId: 'shared-id',
            rateLimits: {
              ...usage,
              provider: 'claude',
              session: { ...usage.session!, usedPercent: 99 }
            },
            updatedAt: Date.now(),
            isFetching: false
          }
        ],
        inactiveCodexAccounts: [
          {
            accountId: 'shared-id',
            rateLimits: {
              ...usage,
              provider: 'codex',
              session: { ...usage.session!, usedPercent: 99 }
            },
            updatedAt: Date.now(),
            isFetching: false
          }
        ]
      })
    },
    setup: () => {
      calls = 0
      if (wsl) {
        window.api.codexAccounts.list = async () => codex
        window.api.claudeAccounts.list = async () => ({ accounts: [], activeAccountId: null })
      }
      window.api.runtimeEnvironments.subscribe = async (_args, handlers) => {
        queueMicrotask(() =>
          handlers.onResponse?.({
            id: 'fixture',
            _meta: { runtimeId: 'fixture' },
            ok: true,
            result: { type: 'snapshot', snapshot: { claude, codex, rateLimits: remote } }
          })
        )
        return { sendBinary: () => {}, unsubscribe: () => {} }
      }

      window.api.runtimeEnvironments.call = async ({ method }) => {
        if (method === 'preflight.diagnoseCodexConnection') {
          calls += 1
          return diagnostic === 'old-host'
            ? {
                id: 'fixture',
                _meta: { runtimeId: 'fixture' },
                ok: false,
                error: { code: 'method_not_found', message: 'Unknown method' }
              }
            : {
                id: 'fixture',
                _meta: { runtimeId: 'fixture' },
                ok: true,
                result: { http: 'passed', websocket: 'failed' }
              }
        }
        return {
          id: 'fixture',
          _meta: { runtimeId: 'fixture' },
          ok: true,
          result:
            method === 'accounts.list'
              ? { claude, codex, rateLimits: remote }
              : method === 'wsl.listDistros'
                ? ['Ubuntu']
                : {
                    runtimeId: 'fixture',
                    hostPlatform: 'win32',
                    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                    minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
                  }
        }
      }
    },
    render: () => (
      <div className="flex h-[720px] items-end bg-background p-3">
        {provider === 'claude' ? (
          <ClaudeSwitcherForOwner
            claude={usage}
            iconOnly={false}
            ownerUsage={ownerUsage}
            owner={{
              target: { kind: 'environment', environmentId: 'windows' },
              wslHostDistro: null
            }}
          />
        ) : (
          <CodexSwitcherMenu codex={usage} ownerUsage={ownerUsage} />
        )}
      </div>
    ),
    interact: async (frame) => {
      if (diagnostic) {
        await setRendererUiLanguage('en')
      }
      frame
        .querySelector<HTMLButtonElement>('button[aria-label]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      if (!diagnostic) {
        return
      }
      const menuItem = await waitForDiagnostic(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
          (item) => item.textContent?.trim() === 'Check Codex connection'
        )
      )
      if (calls !== 0) {
        throw new Error('Opening Usage started a Codex connection check')
      }
      if (diagnostic === 'ready') {
        return
      }
      menuItem.click()
      await waitForDiagnostic(() => {
        const expected =
          diagnostic === 'old-host' ? 'does not support connection diagnostics' : 'WebSocketFailed'
        return Array.from(document.querySelectorAll('[role="status"]')).find((status) =>
          status.textContent?.includes(expected)
        )
      })
      if (Number(calls) !== 1 || !menuItem.isConnected) {
        throw new Error('The connection check did not run once inside the open Usage menu')
      }
    }
  })
}

async function waitForDiagnostic<T>(read: () => T | undefined): Promise<T> {
  for (let frame = 0; frame < 120; frame += 1) {
    const value = read()
    if (value !== undefined) {
      return value
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  throw new Error('Missing Codex diagnostic fixture state')
}
export const claude = fixture('claude')
export const codex = fixture('codex')

export const wslReset = fixture('codex', true)
export const codexConnectionReady = fixture('codex', false, 'ready')
export const codexConnectionResult = fixture('codex', false, 'result')
export const codexConnectionOldHost = fixture('codex', false, 'old-host')
