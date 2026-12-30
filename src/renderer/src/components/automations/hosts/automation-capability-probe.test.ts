import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import {
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_RUNTIME_CAPABILITIES
} from '#shared/automations/automation-runtime-capabilities'
import type { AutomationAuthorityRef } from '#shared/automations/ownership/automation-owner-ref'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as CompatibilityProbe from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import {
  AutomationHostScopeUnsupportedError,
  prepareAutomationLaunchSetup
} from './automation-capability-probe'
import { createAutomationForDestination } from './automation-scoped-list-client'

const { callRuntimeRpcMock, getRuntimeEnvironmentStatusMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn<typeof RuntimeRpcCall.callRuntimeRpc>(),
  getRuntimeEnvironmentStatusMock: vi.fn<typeof CompatibilityProbe.getRuntimeEnvironmentStatus>()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: callRuntimeRpcMock
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  getRuntimeEnvironmentStatus: getRuntimeEnvironmentStatusMock
}))

const REMOTE_AUTHORITY: AutomationAuthorityRef = {
  kind: 'runtime',
  environmentId: 'env-old',
  pairingRevision: 1
}

function makeCreateInput(overrides: Partial<AutomationCreateInput> = {}): AutomationCreateInput {
  return {
    name: 'Nightly fix',
    prompt: 'Fix issues',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    keepWorkersOpen: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    missedRunGraceMinutes: 720,
    ...overrides
  }
}

afterEach(() => {
  callRuntimeRpcMock.mockReset()
  getRuntimeEnvironmentStatusMock.mockReset()
})

describe('keepWorkersOpen runtime capability negotiation', () => {
  it('refuses creating or moving an automation with keepWorkersOpen: true onto an older host before calling automation.create', async () => {
    getRuntimeEnvironmentStatusMock.mockResolvedValue({
      runtimeId: 'rt-old',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [
        AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
        AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
        AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY
      ]
    })

    await expect(
      createAutomationForDestination(
        REMOTE_AUTHORITY,
        makeCreateInput({
          keepWorkersOpen: true,
          creationKey: 'move-key-1',
          launchSetupPatch: { surface: 'terminal' }
        }),
        { selector: { kind: 'self' } }
      )
    ).rejects.toBeInstanceOf(AutomationHostScopeUnsupportedError)

    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
  })

  it('allows keepWorkersOpen: false on older hosts and allows keepWorkersOpen: true on capable hosts', async () => {
    const oldStatus = {
      capabilities: [
        AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
        AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY
      ]
    }
    await expect(
      prepareAutomationLaunchSetup(
        REMOTE_AUTHORITY,
        makeCreateInput({ keepWorkersOpen: false }),
        oldStatus
      )
    ).resolves.toMatchObject({ keepWorkersOpen: false })

    const capableStatus = { capabilities: [...AUTOMATION_RUNTIME_CAPABILITIES] }
    await expect(
      prepareAutomationLaunchSetup(
        REMOTE_AUTHORITY,
        makeCreateInput({ keepWorkersOpen: true, launchSetupPatch: { surface: 'terminal' } }),
        capableStatus
      )
    ).resolves.toMatchObject({ keepWorkersOpen: true })
  })
})
