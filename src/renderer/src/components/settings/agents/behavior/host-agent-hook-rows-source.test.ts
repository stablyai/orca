// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { mutateHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { HostSettingsReply } from '../../host-scope/use-host-setting'
import { useHostAgentHookRows } from './host-agent-hook-rows-source'

vi.mock('@/store/index', () => {
  const state = {
    runtimeDetectedAgentIds: { 'paired-host': ['claude', 'codex'] },
    ensureRuntimeDetectedAgents: async () => {}
  }
  return { useAppStore: (select: (appState: typeof state) => unknown) => select(state) }
})

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => true
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

afterEach(() => vi.unstubAllGlobals())

it('keeps the paired host rows from the availability reload when refocus answers later', async () => {
  const host = { environmentId: 'paired-host', pairingRevision: 1 }
  const initialSettings = { agentHookConsent: { codex: 'granted' } } satisfies HostSettingsReply
  const focusRead = Promise.withResolvers<{ settings: HostSettingsReply }>()
  const availabilityRead = Promise.withResolvers<{ settings: HostSettingsReply }>()
  const settingsReplies = [
    Promise.resolve({ settings: initialSettings }),
    focusRead.promise,
    availabilityRead.promise
  ]
  const codexStatus = {
    agent: 'codex',
    state: 'not_installed',
    configPath: '',
    managedHooksPresent: false
  }
  const statusReplies = [[], [codexStatus], []]
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method) => {
    if (method === 'settings.get') {
      return settingsReplies.shift()
    }
    if (method === 'agentHooks.statuses') {
      return { statuses: statusReplies.shift() }
    }
    if (method === 'settings.mutateAgentLaunch') {
      return { settings: {} }
    }
    throw new Error(`Unexpected RPC: ${method}`)
  })
  let reportWindowActive = (_active: boolean): void => {}
  vi.stubGlobal('api', {
    ui: {
      isWindowActive: async () => true,
      onWindowActiveChanged: (listener: typeof reportWindowActive) => {
        reportWindowActive = listener
        return () => {}
      }
    }
  })

  const { result } = renderHook(() =>
    useHostAgentHookRows(host.environmentId, host.pairingRevision, 'Update failed')
  )
  await act(async () => {})
  expect(result.current.agents).toEqual(['claude', 'codex'])
  act(() => reportWindowActive(false))
  act(() => reportWindowActive(true))
  await act(async () => {
    await mutateHostAgentLaunchSettings(host, {
      type: 'availability',
      agent: 'claude',
      enabled: false
    })
  })
  await act(async () => {
    availabilityRead.resolve({
      settings: { disabledTuiAgents: ['claude'], agentHookConsent: { codex: 'declined' } }
    })
  })
  const latestRows = {
    agents: ['codex'],
    consent: { codex: 'declined' },
    statuses: [codexStatus]
  }
  expect(result.current).toMatchObject(latestRows)

  await act(async () => {
    focusRead.resolve({ settings: initialSettings })
  })
  expect(result.current).toMatchObject(latestRows)
})
