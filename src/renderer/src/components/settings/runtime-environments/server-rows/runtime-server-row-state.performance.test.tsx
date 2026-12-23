// @vitest-environment happy-dom
// Perf contract (#75969, Settings remote server row display-label state): with a relayed WSL host
// present, each mounted server row must not subscribe to all host statuses or rescan all
// environments via relayedWslDirectCopies per status tick. Initial mount scales linearly with row
// count, and unrelated status ticks cause zero row rescans or re-renders.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import type { relayedWslDirectCopies } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import type * as HostRenameRemove from '../../../sidebar/host-lifecycle/host-rename-remove'
import { useAppStore } from '@/store'

const counts = vi.hoisted(() => ({
  identityLookups: 0,
  relayEnvScans: 0,
  rowRenders: 0
}))

vi.mock('../../../sidebar/host-lifecycle/host-rename-remove', async (importOriginal) => {
  const actual = await importOriginal<typeof HostRenameRemove>()
  return {
    ...actual,
    resolveHostDisplayLabelIdentity: (
      ...args: Parameters<typeof actual.resolveHostDisplayLabelIdentity>
    ) => {
      counts.identityLookups += 1
      return actual.resolveHostDisplayLabelIdentity(...args)
    }
  }
})

vi.mock(
  '../../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies',
  async (importOriginal) => {
    const actual = await importOriginal<{
      relayedWslDirectCopies: typeof relayedWslDirectCopies
    }>()
    return {
      ...actual,
      relayedWslDirectCopies: (...args: Parameters<typeof actual.relayedWslDirectCopies>) => {
        counts.relayEnvScans += args[1].length
        return actual.relayedWslDirectCopies(...args)
      }
    }
  }
)

import { useRuntimeServerRowState } from './runtime-server-row-state'

afterEach(() => {
  cleanup()
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState(), true)
  counts.identityLookups = 0
  counts.relayEnvScans = 0
  counts.rowRenders = 0
})

function makeEnvironment(index: number): PublicKnownRuntimeEnvironment {
  return {
    id: `env-${index}`,
    name: `Server ${index}`,
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'Primary', endpoint: 'ws://127.0.0.1:1' }],
    preferredEndpointId: 'ep-1'
  }
}

function makeVerifiedStatus(environmentId: string, sequence: number) {
  const status: RuntimeStatus = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities: [],
    hostDescriptor: { installationId: `inst-${environmentId}` }
  }
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 1,
    sequence,
    checkedAt: sequence,
    status,
    verification: 'verified',
    transport: 'ready'
  })
}

function ServerRowProbe({ environment }: { environment: PublicKnownRuntimeEnvironment }) {
  counts.rowRenders += 1
  const state = useRuntimeServerRowState(environment, undefined)
  return <div data-row={environment.id}>{state.title}</div>
}

function measureRows(rowCount: number) {
  cleanup()
  counts.identityLookups = 0
  counts.relayEnvScans = 0
  counts.rowRenders = 0

  const environments = Array.from({ length: rowCount }, (_, i) => makeEnvironment(i))
  const statuses = new Map(environments.map((env) => [env.id, makeVerifiedStatus(env.id, 1)]))
  setRelayedWslHosts([
    {
      environmentId: 'relayed-wsl:win:Ubuntu',
      pairedEnvironmentId: 'win',
      pairedName: 'Desk PC',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'ready',
      installationId: 'inst-env-0',
      runtimeId: 'rt-env-0'
    }
  ])
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ hostSettingOverrides: {} }),
    runtimeEnvironments: environments,
    sshTargetLabels: new Map(),
    runtimeStatusByEnvironmentId: statuses
  })

  render(
    <>
      {environments.map((environment) => (
        <ServerRowProbe key={environment.id} environment={environment} />
      ))}
    </>
  )
  const mountWork = counts.identityLookups + counts.relayEnvScans
  const mountRelayScans = counts.relayEnvScans

  // Fire unrelated host status ticks while all N rows stay mounted with a relay present.
  counts.identityLookups = 0
  counts.relayEnvScans = 0
  counts.rowRenders = 0
  for (let tick = 2; tick <= 6; tick += 1) {
    act(() => {
      const next = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
      next.set('unrelated-host', makeVerifiedStatus('unrelated-host', tick))
      useAppStore.setState({ runtimeStatusByEnvironmentId: next })
    })
  }
  const unrelatedTickWork = counts.identityLookups + counts.relayEnvScans
  const unrelatedTickRenders = counts.rowRenders

  // A status tick on one mounted row updates only that row and triggers zero relay rescans.
  counts.identityLookups = 0
  counts.relayEnvScans = 0
  counts.rowRenders = 0
  act(() => {
    const next = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    next.set('env-0', makeVerifiedStatus('env-0', 99))
    useAppStore.setState({ runtimeStatusByEnvironmentId: next })
  })
  const singleRowTickRenders = counts.rowRenders
  const singleRowTickRelayScans = counts.relayEnvScans

  return {
    mountWork,
    mountRelayScans,
    unrelatedTickWork,
    unrelatedTickRenders,
    singleRowTickRenders,
    singleRowTickRelayScans
  }
}

it('scales linearly from N to 10N mounted rows with a relay and does zero rescans on unrelated status ticks', () => {
  const n = measureRows(10)
  const tenN = measureRows(100)

  expect(n.mountRelayScans).toBe(0)
  expect(tenN.mountRelayScans).toBe(0)
  expect(n.mountWork).toBe(30)
  expect(tenN.mountWork).toBe(300)
  expect(tenN.mountWork / n.mountWork).toBe(10)

  expect(n.unrelatedTickWork).toBe(0)
  expect(n.unrelatedTickRenders).toBe(0)
  expect(tenN.unrelatedTickWork).toBe(0)
  expect(tenN.unrelatedTickRenders).toBe(0)

  expect(tenN.singleRowTickRenders).toBe(1)
  expect(tenN.singleRowTickRelayScans).toBe(0)
})
