// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { TooltipProvider } from '../../ui/tooltip'
import { requestSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { ProviderSettings } from './provider-settings-dialog'

type HostCall = { environmentId: string; method: string; params?: unknown }

const { compatible, hostCall } = vi.hoisted(() => ({
  compatible: vi.fn(),
  hostCall: vi.fn<(call: HostCall) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: (...args: unknown[]) => compatible(...args)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (call: HostCall) => hostCall(call)
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

function hostStatus(environmentId: string): RuntimeEnvironmentStatus {
  const status = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    status,
    checkedAt: 1,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

function makeModel(overrides?: Partial<AccountsPaneSectionModel>): AccountsPaneSectionModel {
  const model = {
    settings: getDefaultSettings('/test'),
    updateSettings: vi.fn(),
    searchQuery: '',
    accountOwner: { kind: 'environment' as const, environmentId: 'host-a' },
    accountRuntime: { runtime: 'host' as const, wslDistro: null, label: 'Remote Linux' },
    isRemoteAccountScope: true,
    recordFeatureInteraction: vi.fn(),
    pausedAccounts: null,
    visibleClaudeAccounts: [],
    visibleCodexAccounts: [],
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test model provides every field read by ProviderSettings.
  return model as unknown as AccountsPaneSectionModel
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('ProviderSettings remote Claude usage search focus', () => {
  beforeEach(() => {
    compatible.mockReset().mockResolvedValue(null)
    hostCall.mockReset()
    clearRuntimeEnvironmentConnectionGenerations()
    useAppStore.getState().retainRuntimeEnvironmentStatuses([])
    useAppStore.getState().setRuntimeEnvironmentStatus('host-a', hostStatus('host-a'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps focus inside the dialog while remote settings load and moves focus to the switch once ready', async () => {
    const deferred = Promise.withResolvers<unknown>()
    hostCall.mockImplementationOnce(() => deferred.promise)

    render(
      <TooltipProvider>
        <ProviderSettings provider="claude" model={makeModel()} canRotate={false} />
      </TooltipProvider>
    )

    const anchor = document.getElementById('accounts-claude-polling')
    expect(anchor).not.toBeNull()
    act(() => {
      requestSettingsTargetReveal(anchor!)
    })
    await flush()

    const dialog = screen.getByRole('dialog')
    const usageSwitch = document.getElementById('claude-oauth-usage')
    expect(usageSwitch).toBeInstanceOf(HTMLButtonElement)
    expect(usageSwitch?.hasAttribute('disabled')).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)

    deferred.resolve({
      ok: true,
      result: {
        settings: {
          claudeOAuthUsageEnabled: false,
          hostSettingWrites: ['claudeOAuthUsageEnabled']
        }
      }
    })
    await flush()

    expect(usageSwitch?.hasAttribute('disabled')).toBe(false)
    expect(usageSwitch?.getAttribute('aria-checked')).toBe('false')
    expect(document.activeElement).toBe(usageSwitch)
  })

  it('does not steal focus if the user moved focus inside the dialog before remote settings finish loading', async () => {
    const deferred = Promise.withResolvers<unknown>()
    hostCall.mockImplementationOnce(() => deferred.promise)

    render(
      <TooltipProvider>
        <ProviderSettings provider="claude" model={makeModel()} canRotate={false} />
      </TooltipProvider>
    )

    const anchor = document.getElementById('accounts-claude-polling')
    act(() => {
      requestSettingsTargetReveal(anchor!)
    })
    await flush()

    const doneButton = screen.getByRole('button', { name: 'Done' })
    act(() => {
      doneButton.focus()
    })
    expect(document.activeElement).toBe(doneButton)

    deferred.resolve({
      ok: true,
      result: {
        settings: {
          claudeOAuthUsageEnabled: true,
          hostSettingWrites: ['claudeOAuthUsageEnabled']
        }
      }
    })
    await flush()

    const usageSwitch = document.getElementById('claude-oauth-usage')
    expect(usageSwitch?.hasAttribute('disabled')).toBe(false)
    expect(document.activeElement).toBe(doneButton)
  })

  it('keeps the switch disabled and focus inside the dialog on an older remote host', async () => {
    const deferred = Promise.withResolvers<unknown>()
    hostCall.mockImplementationOnce(() => deferred.promise)

    render(
      <TooltipProvider>
        <ProviderSettings provider="claude" model={makeModel()} canRotate={false} />
      </TooltipProvider>
    )

    const anchor = document.getElementById('accounts-claude-polling')
    act(() => {
      requestSettingsTargetReveal(anchor!)
    })
    await flush()

    const dialog = screen.getByRole('dialog')
    deferred.resolve({
      ok: true,
      result: {
        settings: {
          hostSettingWrites: []
        }
      }
    })
    await flush()

    const usageSwitch = document.getElementById('claude-oauth-usage')
    expect(usageSwitch?.hasAttribute('disabled')).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })
})
