// A suspended host without a VM is a WSL host its paired machine stopped idle: it reads asleep,
// while a suspended VM keeps the VM word.
import { expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../shared/work-items/task-source-runtime-capabilities'
import { getTaskSourceHostAvailabilityForHost } from '../task-page-source-context'
import { getAvailabilityStatusLabel } from './task-source-host-status-labels'

const suspendedHost = (vm: boolean): ExecutionHostRegistryEntry => ({
  id: toRuntimeExecutionHostId('host-1'),
  kind: 'runtime',
  label: 'Host',
  detail: '',
  health: 'suspended',
  capabilities: [TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY],
  ...(vm ? { vmState: 'suspended' as const } : {})
})

const labelFor = (vm: boolean): string | null => {
  const host = suspendedHost(vm)
  const availability = getTaskSourceHostAvailabilityForHost(host, host.id)
  return availability ? getAvailabilityStatusLabel(availability) : null
}

it('labels a suspended host asleep unless a VM explains its suspension', () => {
  expect(labelFor(false)).toBe('asleep')
  expect(labelFor(true)).toBe('suspended')
})
