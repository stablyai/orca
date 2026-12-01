// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentCliUpdate } from '../../../../../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { useNativeChatCliUpdate } from '../../host-access/native-chat-cli-update'
import { NativeChatHostSetupContext } from '../../host-access/native-chat-host-setup'
import { NativeChatHostStatusLine } from './NativeChatHostStatusLine'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: () => new Promise(() => {})
}))

const initial = useAppStore.getState()
const offer: AgentCliUpdate = {
  agent: 'antigravity',
  installedVersion: '1.5.4',
  latestVersion: '1.6.2',
  command: 'agy update',
  runnable: true
}
const lost: AgentCliUpdateRun = {
  phase: 'failed',
  attempt: 1,
  unknown: true,
  targetVersion: '1.6.2',
  output: '',
  finishedAt: 1
}
const noop = (): void => {}

// The chat's real update contract on its host, as the transcript's outdated-agy warning reads it.
function Warning({ target }: { target: RuntimeClientTarget }): React.JSX.Element {
  const update = useNativeChatCliUpdate(target, 'antigravity', noop)
  const setup = useMemo(() => ({ signIn: null, install: null, update }), [update])
  return (
    <TooltipProvider>
      <NativeChatHostSetupContext.Provider value={setup}>
        <NativeChatHostStatusLine presentation="antigravity-outdated" tone="warning" />
      </NativeChatHostSetupContext.Provider>
    </TooltipProvider>
  )
}

function show(target: RuntimeClientTarget, host: AgentCliUpdateHost): void {
  const key = target.kind === 'local' ? '' : target.environmentId
  useAppStore.setState({ agentCliUpdates: new Map([[key, host]]) })
  render(<Warning target={target} />)
}

// The update action, beside a failure chip when the last run failed.
const action = (): HTMLButtonElement =>
  screen.getByRole('button', { name: /^(Check|Try again|Update)$/ })
const antigravityRun = (key: string) => useAppStore.getState().agentCliUpdates.get(key)?.runs

beforeEach(() => {
  callRuntimeRpc.mockReset()
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('NativeChatHostStatusLine update action', () => {
  it('offers Check for a lost reply and settles it without starting another update', async () => {
    callRuntimeRpc.mockResolvedValue({
      updates: [],
      current: ['antigravity'],
      verifiedVersions: { antigravity: '1.6.2' }
    })
    show({ kind: 'local' }, { updates: [offer], runs: { antigravity: lost } })

    expect(action().textContent).toBe('Check')
    expect(action().disabled).toBe(false)
    await act(async () => fireEvent.click(action()))

    expect(antigravityRun('')?.antigravity).toEqual({
      phase: 'verified',
      attempt: 1,
      version: '1.6.2'
    })
  })

  it('disables the action on a contact-revoked or removed host', () => {
    const status = createCompatibleRuntimeStatusResponse().result
    useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'revoked' })])
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([
        [
          'revoked',
          {
            status: null,
            checkedAt: 1,
            snapshot: {
              status,
              environmentId: 'revoked',
              pairingRevision: 1,
              sequence: 1,
              checkedAt: 1,
              verification: 'blocked',
              transport: 'disconnected'
            }
          }
        ]
      ])
    })
    show(
      { kind: 'environment', environmentId: 'revoked' },
      { updates: [offer], runs: { antigravity: lost } }
    )
    expect(action().textContent).toBe('Try again')
    expect(action().disabled).toBe(true)
    cleanup()

    useAppStore.setState({ removedRuntimeEnvironmentIds: new Set(['revoked']) })
    render(<Warning target={{ kind: 'environment', environmentId: 'revoked' }} />)
    expect(action().disabled).toBe(true)
  })

  it('disables Update for an offer Orca cannot run', () => {
    show({ kind: 'local' }, { updates: [{ ...offer, runnable: false }], runs: {} })

    expect(action().textContent).toBe('Update')
    expect(action().disabled).toBe(true)
  })

  it('starts a runnable update', async () => {
    callRuntimeRpc.mockImplementation(async (_target, method: string) =>
      method === 'agentCliUpdate.run'
        ? { ok: true, verifiedVersion: '1.6.2' }
        : { updates: [], current: ['antigravity'] }
    )
    show({ kind: 'local' }, { updates: [offer], runs: {} })

    expect(action().textContent).toBe('Update')
    expect(action().disabled).toBe(false)
    await act(async () => fireEvent.click(action()))

    expect(antigravityRun('')?.antigravity).toMatchObject({ phase: 'verified', version: '1.6.2' })
    expect(screen.getByText(/Antigravity CLI updated/)).toBeTruthy()
  })
})
