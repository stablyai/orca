// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AntigravityAgyCliRow } from './AntigravityAgyCliRow'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: () => new Promise(() => {})
}))

const initial = useAppStore.getState()
const lost = {
  phase: 'failed',
  attempt: 1,
  unknown: true,
  targetVersion: '1.6.2',
  output: '',
  finishedAt: 1
} as const
const blocked = {
  phase: 'failed',
  attempt: 2,
  blocked: true,
  output: 'The updater process could not be verified as stopped.',
  finishedAt: 1
} as const
const manualOffer = {
  agent: 'antigravity',
  installedVersion: '1.5.4',
  latestVersion: '1.6.2',
  command: 'agy update',
  runnable: false
} as const

function show(owner: RuntimeClientTarget, host: AgentCliUpdateHost) {
  const key = owner.kind === 'local' ? '' : owner.environmentId
  useAppStore.setState({ agentCliUpdates: new Map([[key, host]]) })
  return render(
    <TooltipProvider>
      <AntigravityAgyCliRow owner={owner} installed checking={false} onCheckAgain={() => {}} />
    </TooltipProvider>
  )
}

const methods = () => callRuntimeRpc.mock.calls.map(([, method]) => method)

beforeEach(() => {
  callRuntimeRpc.mockReset()
  callRuntimeRpc.mockResolvedValue({ updates: [] })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('AntigravityAgyCliRow recovery', () => {
  it('keeps an unconfirmed update and a read-only Check with no offer', async () => {
    show({ kind: 'local' }, { updates: [], runs: { antigravity: lost } })

    expect(screen.getByText('Installed on this host.')).toBeTruthy()
    expect(screen.queryByText('Try again')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check' })))

    expect(methods()).toContain('agentCliUpdate.check')
    expect(methods()).not.toContain('agentCliUpdate.run')
  })

  it('keeps a blocked update beside a manual offer without starting another', async () => {
    show({ kind: 'local' }, { updates: [manualOffer], runs: { antigravity: blocked } })

    expect(screen.getByText('v1.5.4 · v1.6.2 available')).toBeTruthy()
    expect(screen.queryByText('Try again')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check' })))

    expect(methods()).not.toContain('agentCliUpdate.run')
  })

  it('offers Check to an offline peer under the same pairing but not to a revoked one', () => {
    const status = createCompatibleRuntimeStatusResponse().result
    status.capabilities = ['agent-cli-update.v1']
    const peer = (verification: 'blocked' | 'unavailable') =>
      new Map([
        [
          'peer',
          {
            status: null,
            checkedAt: 1,
            snapshot: {
              status,
              environmentId: 'peer',
              pairingRevision: 1,
              sequence: 1,
              checkedAt: 1,
              verification,
              transport: 'disconnected' as const
            }
          }
        ]
      ])
    useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'peer' })])
    useAppStore.setState({ runtimeStatusByEnvironmentId: peer('blocked') })
    const owner = { kind: 'environment', environmentId: 'peer' } as const
    show(owner, { updates: [], runs: { antigravity: lost } })
    expect(screen.queryByRole('button', { name: 'Check' })).toBeNull()

    act(() => useAppStore.setState({ runtimeStatusByEnvironmentId: peer('unavailable') }))
    expect(screen.getByRole('button', { name: 'Check' })).toBeTruthy()
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })
})
