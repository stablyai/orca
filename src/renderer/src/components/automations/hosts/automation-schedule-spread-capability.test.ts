import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const status = vi.hoisted((): { capabilities: string[]; probes: number } => ({
  capabilities: [],
  probes: 0
}))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', async () => {
  const { createCompatibleRuntimeStatusResponse } =
    await import('@/runtime/rpc/testing/runtime-compatibility-test-fixture')
  return {
    getRuntimeEnvironmentStatus: vi.fn(async (environmentId: string) => {
      status.probes += 1
      return {
        ...createCompatibleRuntimeStatusResponse(environmentId).result,
        capabilities: status.capabilities
      }
    })
  }
})

import { AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import {
  AutomationHostScopeUnsupportedError,
  prepareAutomationLaunchSetup,
  resetAutomationCapabilityProbes
} from './automation-capability-probe'

const runtimeAuthority = { kind: 'runtime', environmentId: 'env-1', pairingRevision: 0 } as const

beforeEach(() => {
  resetAutomationCapabilityProbes()
  status.capabilities = []
  status.probes = 0
})

afterEach(() => {
  resetAutomationCapabilityProbes()
})

describe('schedule-spread opt-out host capability', () => {
  it('refuses the opt-out on a runtime host without the capability', async () => {
    await expect(
      prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: true })
    ).rejects.toBeInstanceOf(AutomationHostScopeUnsupportedError)
  })

  it('round-trips the opt-out on a runtime host with the capability', async () => {
    status.capabilities = [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]
    await expect(
      prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: true })
    ).resolves.toMatchObject({ skipScheduleSpread: true })
  })

  it('never probes the host when the opt-out is absent or false', async () => {
    await expect(prepareAutomationLaunchSetup(runtimeAuthority, {})).resolves.toEqual({})
    await expect(
      prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: false })
    ).resolves.toMatchObject({ skipScheduleSpread: false })
    expect(status.probes).toBe(0)
  })

  it('always allows the opt-out on this desktop', async () => {
    await expect(
      prepareAutomationLaunchSetup({ kind: 'desktop' }, { skipScheduleSpread: true })
    ).resolves.toMatchObject({ skipScheduleSpread: true })
    expect(status.probes).toBe(0)
  })
})
