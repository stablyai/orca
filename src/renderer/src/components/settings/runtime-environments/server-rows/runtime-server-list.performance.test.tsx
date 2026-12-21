// @vitest-environment happy-dom
// Perf contract (#75969, Settings remote server list duplicate-sibling labels): resolving display
// labels for same-host-key duplicates must not do k(k-1) all-pairs selector calls per render or
// rescan on probe completions. First two entries per fingerprint are indexed once per catalog,
// label resolution stays <= N (at most 2 per duplicate group), probe updates do 0 label calls,
// and renaming a sibling reactively updates the first-match duplicate label.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { TooltipProvider } from '../../../ui/tooltip'
import type * as HostRenameRemove from '../../../sidebar/host-lifecycle/host-rename-remove'
import type * as DisplayLabel from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { ManagedServerCatalog } from '../managed-servers/use-managed-server-catalog'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'

const counts = vi.hoisted(() => ({
  labelCalls: 0
}))

vi.mock('../../../sidebar/host-lifecycle/host-rename-remove', async (importOriginal) => {
  const actual = await importOriginal<typeof HostRenameRemove>()
  return {
    ...actual,
    resolveRuntimeEnvironmentDisplayLabel: (
      ...args: Parameters<typeof actual.resolveRuntimeEnvironmentDisplayLabel>
    ) => {
      counts.labelCalls += 1
      return actual.resolveRuntimeEnvironmentDisplayLabel(...args)
    }
  }
})

vi.mock('@/runtime/hosts/display/execution-host-display-label', async (importOriginal) => {
  const actual = await importOriginal<typeof DisplayLabel>()
  return {
    ...actual,
    selectExecutionHostDisplayLabel: (
      ...args: Parameters<typeof actual.selectExecutionHostDisplayLabel>
    ) => {
      counts.labelCalls += 1
      return actual.selectExecutionHostDisplayLabel(...args)
    }
  }
})

import { RuntimeServerList } from './runtime-server-list'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  counts.labelCalls = 0
})

const EMPTY_MANAGED_CATALOG: ManagedServerCatalog = {
  api: undefined,
  targets: [],
  emptyTargets: [],
  pending: [],
  resumingId: null,
  loadFailed: false,
  reload: async () => {},
  resume: async () => {}
}

const NOOP = (): void => {}
const EMPTY_UPDATES = new Map()

function makeSameKeyEnvironments(count: number): PublicKnownRuntimeEnvironment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `dup-${index}`,
    name: `Server ${index}`,
    hostKeyFingerprint: 'fp-shared',
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'Primary', endpoint: 'ws://127.0.0.1:1' }],
    preferredEndpointId: 'ep-1'
  }))
}

function renderList(
  environments: PublicKnownRuntimeEnvironment[],
  detailsByEnvironmentId: Record<string, RuntimeHostDetails> = {}
) {
  return render(
    <TooltipProvider>
      <RuntimeServerList
        environments={environments}
        detailsByEnvironmentId={detailsByEnvironmentId}
        activeRuntimeEnvironmentId={null}
        remoteServerUpdates={EMPTY_UPDATES}
        remoteServerUpdatesRunning={false}
        connectingId={null}
        switchingValue={null}
        disconnectingId={null}
        removingId={null}
        isBusy={false}
        managedCatalog={EMPTY_MANAGED_CATALOG}
        onConnect={NOOP}
        onDisconnect={NOOP}
        onRemove={NOOP}
        onMakeDefault={NOOP}
        onCheckForUpdates={NOOP}
        onRecheck={NOOP}
        rechecking={false}
        onChanged={NOOP}
      />
    </TooltipProvider>
  )
}

function measureSameKeyList(count: number) {
  cleanup()
  counts.labelCalls = 0
  const environments = makeSameKeyEnvironments(count)
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ hostSettingOverrides: {} }),
    runtimeEnvironments: environments,
    sshTargetLabels: new Map()
  })

  const view = renderList(environments)
  const mountCalls = counts.labelCalls

  // Re-rendering with updated probe details must not re-resolve duplicate labels.
  counts.labelCalls = 0
  view.rerender(
    <TooltipProvider>
      <RuntimeServerList
        environments={environments}
        detailsByEnvironmentId={{
          'dup-0': { status: 'error', runtimeStatus: null, compatibility: null, error: 'offline' }
        }}
        activeRuntimeEnvironmentId={null}
        remoteServerUpdates={EMPTY_UPDATES}
        remoteServerUpdatesRunning={false}
        connectingId={null}
        switchingValue={null}
        disconnectingId={null}
        removingId={null}
        isBusy={false}
        managedCatalog={EMPTY_MANAGED_CATALOG}
        onConnect={NOOP}
        onDisconnect={NOOP}
        onRemove={NOOP}
        onMakeDefault={NOOP}
        onCheckForUpdates={NOOP}
        onRecheck={NOOP}
        rechecking={false}
        onChanged={NOOP}
      />
    </TooltipProvider>
  )
  const probeRerenderCalls = counts.labelCalls

  return { mountCalls, probeRerenderCalls }
}

it('resolves at most 2 duplicate labels for 10 and 100 same-key rows and updates first-match text on rename', () => {
  const at10 = measureSameKeyList(10)
  const at100 = measureSameKeyList(100)

  expect(at10.mountCalls).toBe(2)
  expect(at100.mountCalls).toBe(2)
  expect(at10.probeRerenderCalls).toBe(0)
  expect(at100.probeRerenderCalls).toBe(0)

  // Verify first-match reactivity after renaming both partners in a 3-way duplicate group.
  cleanup()
  counts.labelCalls = 0
  const three = makeSameKeyEnvironments(3)
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ hostSettingOverrides: {} }),
    runtimeEnvironments: three,
    sshTargetLabels: new Map()
  })
  renderList(three)

  // Before rename: dup-0 points to Server 1; dup-1 and dup-2 both point to Server 0.
  expect(screen.getAllByText(/Same server as Server 1, paired twice\./)).toHaveLength(1)
  expect(screen.getAllByText(/Same server as Server 0, paired twice\./)).toHaveLength(2)

  act(() => {
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        hostSettingOverrides: {
          [toRuntimeExecutionHostId('dup-0')]: { displayLabel: 'Primary Box' },
          [toRuntimeExecutionHostId('dup-1')]: { displayLabel: 'Backup Box' }
        }
      })
    })
  })

  expect(screen.getAllByText(/Same server as Backup Box, paired twice\./)).toHaveLength(1)
  expect(screen.getAllByText(/Same server as Primary Box, paired twice\./)).toHaveLength(2)
})
