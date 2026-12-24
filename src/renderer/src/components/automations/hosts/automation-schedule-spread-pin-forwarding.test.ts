import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { rpcCalls } = vi.hoisted(() => {
  const calls: { target: unknown; method: string; params: unknown; options: unknown }[] = []
  return { rpcCalls: calls }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: unknown, method: string, params: unknown, options: unknown) => {
    rpcCalls.push({ target, method, params, options })
    return { automation: { id: 'automation-1' } }
  }
}))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', async () => {
  const { createCompatibleRuntimeStatusResponse } =
    await import('@/runtime/rpc/testing/runtime-compatibility-test-fixture')
  const {
    AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
    AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY
  } = await import('../../../../../shared/automations/automation-runtime-capabilities')
  return {
    getRuntimeEnvironmentStatus: vi.fn(async () => ({
      ...createCompatibleRuntimeStatusResponse('host-a').result,
      capabilities: [
        AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
        AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY
      ]
    }))
  }
})

import type { AutomationCreateInput } from '../../../../../shared/automations/automation-definition'
import {
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY
} from '../../../../../shared/automations/automation-runtime-capabilities'
import { resetAutomationCapabilityProbes } from './automation-capability-probe'
import {
  createAutomationForDestination,
  updateAutomationForOwner
} from './automation-scoped-list-client'
import { updateAutomationForTarget } from './automation-host-client'
import {
  compatibilityEntry,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

const runtimeAuthority = { kind: 'runtime', environmentId: 'env-1', pairingRevision: 0 } as const
const capabilities: RuntimeCapability[] = [
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY
]

function publishStatus(runtimeId: string): void {
  runtimeCompatibilityChecks.set(
    'env-1',
    compatibilityEntry({
      ...createCompatibleRuntimeStatusResponse(runtimeId).result,
      capabilities
    })
  )
}

beforeEach(() => {
  resetAutomationCapabilityProbes()
  runtimeCompatibilityChecks.clear()
  rpcCalls.length = 0
  publishStatus('host-a')
})

afterEach(() => {
  resetAutomationCapabilityProbes()
  runtimeCompatibilityChecks.clear()
})

const createInput: AutomationCreateInput = {
  name: 'Nightly',
  prompt: 'Report',
  agentId: 'claude',
  projectId: 'project',
  workspaceMode: 'new_per_run',
  timezone: 'UTC',
  rrule: 'freq=daily;byhour=9;byminute=0',
  dtstart: 0,
  skipScheduleSpread: true
}

describe('schedule-spread runtime pin forwarding', () => {
  it('forwards the confirmed runtime id as expectedEnvironmentRuntimeId on scoped create', async () => {
    await createAutomationForDestination(runtimeAuthority, createInput, {
      selector: { kind: 'self' }
    })

    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.method).toBe('automation.create')
    expect(rpcCalls[0]?.options).toMatchObject({ expectedEnvironmentRuntimeId: 'host-a' })
  })

  it('forwards the confirmed runtime id as expectedEnvironmentRuntimeId on scoped update clearing a saved opt-out', async () => {
    await updateAutomationForOwner(
      { authority: runtimeAuthority, selector: { kind: 'self' } },
      'automation-1',
      { skipScheduleSpread: false },
      undefined,
      true
    )

    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.method).toBe('automation.update')
    expect(rpcCalls[0]?.options).toMatchObject({ expectedEnvironmentRuntimeId: 'host-a' })
  })

  it('forwards the confirmed runtime id as expectedEnvironmentRuntimeId on the legacy target update', async () => {
    await updateAutomationForTarget(
      { id: 'automation-1', skipScheduleSpread: true },
      { skipScheduleSpread: true },
      { kind: 'environment', environmentId: 'env-1' }
    )

    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.method).toBe('automation.update')
    expect(rpcCalls[0]?.options).toMatchObject({ expectedEnvironmentRuntimeId: 'host-a' })
  })
})
