import { describe, expect, it } from 'vitest'
import {
  withoutDuplicateHosts,
  workspaceUsageTargets,
  type WorkspaceUsageComputer
} from './workspace-usage-scope'
import type { HostFacts } from '../../../src/shared/orchestration/hosts/host-registry-contract'

const facts = (installationId: string, resources: HostFacts['resources'] = null): HostFacts => ({
  os: null,
  appVersion: null,
  machineName: null,
  installationId,
  agents: null,
  resources,
  observedAt: '2026-12-09T10:00:00.000Z'
})

const vmResources = {
  ramTotalMib: 16384,
  ramAvailableMib: 8192,
  cpuCount: 4,
  load1: 1.5,
  diskFreeMib: 1024,
  diskTotalMib: 4096,
  pnpmStore: false
}

const slots = { load: 1, maxWorkers: 3, hostClass: 'server' } as const

const coordinator: WorkspaceUsageComputer = {
  id: 'h1',
  name: 'build-box-1',
  connected: true,
  installationId: 'install-1',
  fleetHosts: [
    {
      environmentId: 'local',
      name: 'build-box-1',
      leaseState: null,
      facts: facts('install-1'),
      ...slots
    },
    {
      environmentId: 'env-vm',
      name: 'build-box-2',
      leaseState: 'live',
      facts: facts('install-2', vmResources),
      ...slots
    },
    { environmentId: 'env-pod', name: 'ci-pool', leaseState: 'lost', facts: null, ...slots }
  ]
}

describe('workspace usage scope', () => {
  it('lists the computer and every fleet host it reaches when all hosts are shown', () => {
    expect(workspaceUsageTargets({ kind: 'all' }, coordinator)).toEqual([
      {
        key: 'h1:own',
        name: 'build-box-1',
        via: null,
        identity: 'install-1',
        read: { route: 'own' },
        sample: null,
        history: { computerId: 'h1', host: 'local' }
      },
      {
        key: 'h1:fleet:env-vm',
        name: 'build-box-2',
        via: 'build-box-1',
        identity: 'install-2',
        read: { route: 'fleet', host: 'env-vm' },
        sample: {
          at: '2026-12-09T10:00:00.000Z',
          cpuCount: 4,
          load1: 1.5,
          ramTotalMib: 16384,
          ramAvailableMib: 8192,
          diskFreeMib: 1024,
          diskTotalMib: 4096,
          workers: 1,
          maxWorkers: 3
        },
        history: { computerId: 'h1', host: 'env-vm' }
      },
      {
        key: 'h1:fleet:env-pod',
        name: 'ci-pool',
        via: 'build-box-1',
        identity: null,
        read: null,
        sample: null,
        history: { computerId: 'h1', host: 'env-pod' }
      }
    ])
  })

  it('lists only the selected computer itself when scoped to one host', () => {
    expect(workspaceUsageTargets({ kind: 'host', hostId: 'h1' }, coordinator)).toEqual([
      {
        key: 'h1:own',
        name: 'build-box-1',
        via: null,
        identity: 'install-1',
        read: { route: 'own' },
        sample: null,
        history: { computerId: 'h1', host: 'local' }
      }
    ])
    expect(workspaceUsageTargets({ kind: 'host', hostId: 'h2' }, coordinator)).toEqual([])
  })

  it('asks nothing of a computer the phone is not connected to', () => {
    expect(
      workspaceUsageTargets({ kind: 'all' }, { ...coordinator, connected: false }).map(
        (target) => target.read
      )
    ).toEqual([null, null, null])
  })

  it('lists a host paired to the phone once, as itself, even when a coordinator also reaches it', () => {
    const rows = [
      { key: 'h1:fleet:env-vm', via: 'build-box-1', identity: 'install-2' },
      { key: 'h1:fleet:env-pod', via: 'build-box-1', identity: null },
      { key: 'h2:own', via: null, identity: 'install-2' },
      { key: 'h3:own', via: null, identity: null }
    ]
    expect(withoutDuplicateHosts(rows).map((row) => row.key)).toEqual([
      'h1:fleet:env-pod',
      'h2:own',
      'h3:own'
    ])
  })
})
