// @vitest-environment happy-dom
// Guards #69471: opening the status-bar account submenu performs no settings RPCs per open.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useAppStore } from '@/store/index'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  countIo,
  expectIoAtScale
} from '../../../../../shared/testing/operation-count.test-support'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { CodexSwitcherMenu } from './CodexSwitcherMenu'

const mocks = vi.hoisted(() => ({
  rpcImpl: async (_target: unknown, method: string): Promise<unknown> =>
    method === 'settings.get' ? { value: {} } : {}
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async () => {
  const { wrapIo } = await import('../../../../../shared/testing/operation-count.test-support')
  return {
    callRuntimeRpc: wrapIo('rpc', (target: unknown, method: string) =>
      mocks.rpcImpl(target, method)
    )
  }
})

vi.mock('@/runtime/hosts/capabilities/windows-terminal-capabilities', () => ({
  getWindowsTerminalCapabilityOwnerKey: () => 'remote-1',
  useWindowsTerminalCapabilities: () => ({
    wslAvailable: false,
    wslDistros: [],
    hostPlatform: 'darwin',
    isLoading: false
  })
}))

const OWNER: AccountOwner = {
  target: { kind: 'environment', environmentId: 'remote-1' },
  wslHostDistro: null
}

function usage(percent: number): ProviderRateLimits {
  return {
    provider: 'codex',
    session: { usedPercent: percent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: 1
  }
}

function makeOwnerUsage(accountCount: number): OwnerUsageRateLimits {
  const accounts: ProviderAccountsSnapshot['codex']['accounts'] = Array.from(
    { length: accountCount },
    (_, index) => ({
      id: `codex-${index}`,
      email: `user-${index}@example.com`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    })
  )
  const rateLimits = createEmptyRateLimitState({
    inactiveCodexAccounts: accounts.slice(1).map((account, index) => ({
      accountId: account.id,
      rateLimits: usage(10 + (index % 50)),
      updatedAt: 1,
      isFetching: false
    }))
  })
  const snapshot: ProviderAccountsSnapshot = {
    claude: { accounts: [], activeAccountId: null },
    codex: { accounts, activeAccountId: accounts[0]?.id ?? null },
    rateLimits
  }
  return {
    owner: OWNER,
    rateLimits,
    accounts: snapshot,
    remoteOwner: { environmentId: 'remote-1', label: 'Remote host' },
    refreshRemote: null
  }
}

describe('open status-bar submenu operation-count contract (#69471)', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('issues zero settings RPCs when opening the Codex submenu at N and 10N accounts', async () => {
    vi.useFakeTimers()
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          useAppStore.setState(useAppStore.getInitialState(), true)
          useAppStore.setState({
            settings: { ...getDefaultSettings('/fixture'), activeRuntimeEnvironmentId: 'remote-1' },
            openSettingsTarget: vi.fn(),
            openSettingsPage: vi.fn(),
            recordFeatureInteraction: vi.fn(),
            refreshCodexRateLimitsForTarget: vi.fn(),
            usagePercentageDisplay: 'used',
            rateLimits: createEmptyRateLimitState()
          })
          const view = render(
            <TooltipProvider>
              <CodexSwitcherMenu codex={usage(12)} ownerUsage={makeOwnerUsage(size)} />
            </TooltipProvider>
          )
          await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
          })
          return view
        },
        async () => {
          fireEvent.pointerDown(screen.getByRole('button', { name: /Open Codex details/ }), {
            button: 0,
            ctrlKey: false
          })
          await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
          })
          expect(screen.getByRole('menuitem', { name: /Manage Accounts/ })).toBeDefined()
        },
        {
          n: 2,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: (view) => {
            view.unmount()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
