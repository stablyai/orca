// Project setup on a WSL host its paired machine stopped idle names that host, never a VM.
import { expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { buildProjectHostSetupOptions } from './project-host-setup-options'

it('offers no setup on an asleep WSL host, and says to wake it rather than resume a VM', () => {
  const asleep = {
    id: toRuntimeExecutionHostId('relayed-wsl:win:Ubuntu'),
    kind: 'runtime',
    label: 'Ubuntu on Desk PC',
    detail: 'WSL host',
    health: 'suspended'
  } satisfies ExecutionHostRegistryEntry
  const options = buildProjectHostSetupOptions({
    projectId: 'project-1',
    projectHostSetups: [],
    eligibleRepos: [],
    hosts: [asleep],
    selectedSetup: null,
    groupingSettings: undefined
  })
  expect(options).toEqual([
    expect.objectContaining({
      kind: 'needs-setup',
      hostId: asleep.id,
      isAvailable: false,
      detail: 'This WSL host is asleep. Wake it to set up projects.'
    })
  ])
})

it('keeps the VM copy for a suspended VM host, never the asleep WSL copy', () => {
  const vm = {
    id: toRuntimeExecutionHostId('vm-recipe:dev'),
    kind: 'runtime',
    label: 'Dev VM',
    detail: 'VM',
    health: 'suspended',
    vmState: 'suspended'
  } satisfies ExecutionHostRegistryEntry
  const [option] = buildProjectHostSetupOptions({
    projectId: 'project-1',
    projectHostSetups: [],
    eligibleRepos: [],
    hosts: [vm],
    selectedSetup: null,
    groupingSettings: undefined
  })
  expect(option).toMatchObject({ kind: 'needs-setup', hostId: vm.id, isAvailable: false })
  expect(option.detail).toBe('Resume this VM to set up projects')
  expect(option.detail).not.toContain('This WSL host is asleep')
})
