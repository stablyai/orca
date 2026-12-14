// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { FleetSnapshot } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import { MobileFleetWorkerTree } from './MobileFleetWorkerTree'

vi.mock('react-native', () => vi.importActual('react-native-web'))

// Rows as a coordinator on another build sends them: optional parts left out, not null.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows deliberately break the declared type; that is what this test feeds the tree.
const snapshot = {
  at: '2026-12-10T09:00:00.000Z',
  coordinator: { mode: 'basic' },
  hosts: {
    items: [
      { environmentId: 'local', name: 'build-box-2', load: 1, maxWorkers: 4, workers: [] },
      { environmentId: 'env-no-labels', name: 'build-box-1', leaseState: 'live', workers: [] },
      { environmentId: 'env-no-workers', name: 'ci-pool-7f2a', leaseState: null, labels: {} },
      { environmentId: 'env-no-name', leaseState: 'away', labels: { pool: 'ci-pool' } }
    ]
  },
  pools: { items: [{ pool: { name: 'ci-pool' } }, {}] },
  projects: { items: [] },
  events: { items: [] }
} as unknown as FleetSnapshot

it('draws every host row when a coordinator leaves optional fields out', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(
      <MobileFleetWorkerTree
        snapshot={snapshot}
        selfKey="h2"
        hostName="build-box-2"
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a joined row missing every field but its id, as a sparse coordinator sends it.
        joined={[{ environmentId: 'env-no-labels' } as never]}
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tree only calls setSheet on a tap, which this test never makes.
        actions={{ setSheet: () => {} } as unknown as MobileFleetActions}
        sheets={null}
        others={[]}
        onOpenCoordinator={() => {}}
        agents={null}
        history={null}
        onOpenUsage={null}
        onOpenReclaim={null}
      />
    )
  })
  const text = container.textContent ?? ''
  expect(text).toContain('build-box-1')
  expect(text).toContain('ci-pool-7f2a')
  expect(text).toContain('No placed workers')
  expect(text).toContain('env-no-name')
  act(() => root.unmount())
})
