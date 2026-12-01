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
const blocked: AgentCliUpdateRun = {
  phase: 'failed',
  attempt: 2,
  blocked: true,
  targetVersion: '1.6.2',
  output: 'The updater process could not be verified as stopped.',
  finishedAt: 1
}
const verifiedReply = {
  updates: [],
  current: ['antigravity'],
  verifiedVersions: { antigravity: '1.6.2' }
}
const noop = (): void => {}
const LOCAL: RuntimeClientTarget = { kind: 'local' }
const PEER: RuntimeClientTarget = { kind: 'environment', environmentId: 'peer' }

// The chat's own setup on its host, as the transcript's outdated-agy warning reads it.
function Warning({ target }: { target: RuntimeClientTarget }): React.JSX.Element {
  const update = useNativeChatCliUpdate(target, 'antigravity', noop)
  const setup = useMemo(
    () => ({ signIn: null, install: null, update, host: target }),
    [update, target]
  )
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

/** A paired peer under one pairing, connected or not, and with or without the update capability. */
function pairPeer({ updates, connected }: { updates: boolean; connected: boolean }): void {
  const status = createCompatibleRuntimeStatusResponse().result
  status.capabilities = updates ? ['agent-cli-update.v1', 'agent-cli-update.verified.v1'] : []
  useAppStore
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'peer', pairingRevision: 1 })])
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        'peer',
        connected
          ? { status, checkedAt: 1 }
          : {
              status: null,
              checkedAt: 1,
              snapshot: {
                status,
                environmentId: 'peer',
                pairingRevision: 1,
                sequence: 1,
                checkedAt: 1,
                verification: 'unavailable',
                transport: 'disconnected'
              }
            }
      ]
    ])
  })
}

// The update action, beside a failure chip when the last run failed.
const action = (): HTMLButtonElement | null =>
  screen.queryByRole('button', { name: /^(Check|Try again|Update)$/ })
const sentMethods = (): string[] => callRuntimeRpc.mock.calls.map(([, method]) => String(method))

beforeEach(() => {
  callRuntimeRpc.mockReset()
  // The transport runs `beforeSend` before anything leaves, so a refused update is never sent.
  callRuntimeRpc.mockImplementation(
    async (_target, method: string, _params, options?: { beforeSend?: () => void }) => {
      options?.beforeSend?.()
      return method === 'agentCliUpdate.run'
        ? { ok: true, verifiedVersion: '1.6.2' }
        : verifiedReply
    }
  )
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('NativeChatHostStatusLine update action', () => {
  it('offers no update on a host without the update capability', () => {
    pairPeer({ updates: false, connected: true })
    show(PEER, { updates: [offer], runs: {} })

    expect(screen.getByText(/Antigravity/)).toBeTruthy()
    expect(action()).toBeNull()
  })

  it('checks a lost reply on a disconnected peer under the same pairing, and wakes it', async () => {
    pairPeer({ updates: true, connected: false })
    show(PEER, { updates: [offer], runs: { antigravity: lost } })

    expect(action()?.textContent).toBe('Check')
    await act(async () => fireEvent.click(action() ?? document.body))

    expect(callRuntimeRpc.mock.calls[0]?.[3]).toMatchObject({ wake: true })
    expect(sentMethods()).toEqual(['agentCliUpdate.check'])
  })

  it('does not offer Update on a disconnected peer', () => {
    pairPeer({ updates: true, connected: false })
    show(PEER, { updates: [offer], runs: {} })

    expect(action()?.textContent).toBe('Update')
    expect(action()?.disabled).toBe(true)
  })

  it('offers Check, not Try again, while a blocked updater may still run', () => {
    show(LOCAL, {
      updates: [{ ...offer, runnable: false, command: '' }],
      runs: { antigravity: blocked }
    })

    expect(action()?.textContent).toBe('Check')
    expect(action()?.disabled).toBe(false)
  })

  it('disables Update for an offer Orca cannot run', () => {
    show(LOCAL, { updates: [{ ...offer, runnable: false }], runs: {} })

    expect(action()?.textContent).toBe('Update')
    expect(action()?.disabled).toBe(true)
  })

  it('updates a runnable CLI and says so', async () => {
    show(LOCAL, { updates: [offer], runs: {} })

    expect(action()?.disabled).toBe(false)
    await act(async () => fireEvent.click(action() ?? document.body))

    expect(sentMethods()).toContain('agentCliUpdate.run')
    expect(screen.getByText(/Antigravity CLI updated/)).toBeTruthy()
  })

  it('clears the outdated warning once a Check verifies a lost reply', async () => {
    show(LOCAL, { updates: [offer], runs: { antigravity: lost } })

    expect(action()?.textContent).toBe('Check')
    await act(async () => fireEvent.click(action() ?? document.body))

    expect(sentMethods()).toEqual(['agentCliUpdate.check'])
    expect(screen.getByText(/Antigravity CLI updated/)).toBeTruthy()
    expect(action()).toBeNull()
  })
})
