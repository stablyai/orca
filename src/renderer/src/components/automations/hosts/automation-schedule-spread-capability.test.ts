import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const status = vi.hoisted(
  (): {
    capabilities: RuntimeCapability[]
    probes: number
    runtimeId: string
    queue: { runtimeId: string; capabilities: RuntimeCapability[] }[]
  } => ({
    capabilities: [],
    probes: 0,
    runtimeId: '',
    queue: []
  })
)
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', async () => {
  const { createCompatibleRuntimeStatusResponse } =
    await import('@/runtime/rpc/testing/runtime-compatibility-test-fixture')
  return {
    getRuntimeEnvironmentStatus: vi.fn(async (environmentId: string) => {
      status.probes += 1
      const next = status.queue.shift()
      return {
        ...createCompatibleRuntimeStatusResponse(
          (next?.runtimeId ?? status.runtimeId) || environmentId
        ).result,
        capabilities: next?.capabilities ?? status.capabilities
      }
    })
  }
})

import { AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import {
  AutomationHostScopeUnsupportedError,
  getConfirmedAutomationRuntimeId,
  prepareAutomationLaunchSetup,
  resetAutomationCapabilityProbes
} from './automation-capability-probe'
import {
  compatibilityEntry,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

const runtimeAuthority = { kind: 'runtime', environmentId: 'env-1', pairingRevision: 0 } as const

beforeEach(() => {
  resetAutomationCapabilityProbes()
  runtimeCompatibilityChecks.clear()
  status.capabilities = []
  status.probes = 0
  status.runtimeId = ''
  status.queue = []
})

afterEach(() => {
  resetAutomationCapabilityProbes()
  runtimeCompatibilityChecks.clear()
})

/** Simulates the status publication a replacement host makes in the compatibility cache. */
function publishStatus(runtimeId: string, capabilities: RuntimeCapability[]): void {
  runtimeCompatibilityChecks.set(
    'env-1',
    compatibilityEntry({
      ...createCompatibleRuntimeStatusResponse(runtimeId).result,
      capabilities
    })
  )
}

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

  it('does not inherit a cached positive after the host is replaced within the TTL', async () => {
    status.runtimeId = 'host-a'
    status.capabilities = [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]
    publishStatus('host-a', status.capabilities)
    await expect(
      prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: true })
    ).resolves.toMatchObject({ skipScheduleSpread: true })
    const probesAfterA = status.probes

    // The environment is now served by a different, unsupported host.
    status.runtimeId = 'host-b'
    status.capabilities = []
    publishStatus('host-b', [])
    await expect(
      prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: true })
    ).rejects.toBeInstanceOf(AutomationHostScopeUnsupportedError)
    expect(status.probes).toBeGreaterThan(probesAfterA)
  })

  it('re-probes when a shared in-flight probe answers for the predecessor host', async () => {
    publishStatus('host-b', [])
    status.queue = [
      {
        runtimeId: 'host-a',
        capabilities: [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]
      },
      { runtimeId: 'host-b', capabilities: [] }
    ]
    await expect(
      prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: true })
    ).rejects.toBeInstanceOf(AutomationHostScopeUnsupportedError)
    expect(status.probes).toBe(2)
  })

  it('refuses an explicit false clear of a saved opt-out on an unsupported host', async () => {
    await expect(
      prepareAutomationLaunchSetup(
        runtimeAuthority,
        { skipScheduleSpread: false },
        { currentSkipScheduleSpread: true }
      )
    ).rejects.toBeInstanceOf(AutomationHostScopeUnsupportedError)

    status.capabilities = [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]
    await expect(
      prepareAutomationLaunchSetup(
        runtimeAuthority,
        { skipScheduleSpread: false },
        { currentSkipScheduleSpread: true }
      )
    ).resolves.toMatchObject({ skipScheduleSpread: false })
  })

  it('exposes the confirmed runtime id only while it matches the observed host', async () => {
    status.runtimeId = 'host-a'
    status.capabilities = [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]
    publishStatus('host-a', status.capabilities)
    await prepareAutomationLaunchSetup(runtimeAuthority, { skipScheduleSpread: true })
    expect(getConfirmedAutomationRuntimeId(runtimeAuthority)).toBe('host-a')

    publishStatus('host-b', [])
    expect(getConfirmedAutomationRuntimeId(runtimeAuthority)).toBeUndefined()
    expect(() => getConfirmedAutomationRuntimeId(runtimeAuthority, true)).toThrow(
      AutomationHostScopeUnsupportedError
    )
  })

  it('always allows the opt-out on this desktop', async () => {
    await expect(
      prepareAutomationLaunchSetup({ kind: 'desktop' }, { skipScheduleSpread: true })
    ).resolves.toMatchObject({ skipScheduleSpread: true })
    expect(status.probes).toBe(0)
  })
})
