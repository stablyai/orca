import { afterEach, expect, it, vi } from 'vitest'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '../../rpc/compatibility/runtime-compatibility-cache'
import { getRuntimeEnvironmentStatus } from '../../rpc/compatibility/runtime-compatibility-probe'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import { resolveHostPlatform } from '../platform/execution-host-facts'
import { runtimeHostStatusEntry } from '../../../store/slices/runtime-status/views/runtime-host-status-entry'

const environmentId = 'relayed-wsl:windows:ubuntu'
const statuses = new Map<string, RuntimeEnvironmentStatus>()

afterEach(() => {
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
})

async function probeLinuxHost(): Promise<void> {
  const response = createCompatibleRuntimeStatusResponse('ubuntu-runtime')
  response.result.hostPlatform = 'linux'
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { call: async () => response } }
  })
  await getRuntimeEnvironmentStatus(environmentId)
}

it('uses the relayed host’s reported OS without claiming ownership of its runtime', async () => {
  const target = {
    host: parseExecutionHostId(toRuntimeExecutionHostId(environmentId)),
    nestedSshTargetId: null,
    sshOwnerEnvironmentId: null,
    workspacePath: '/home/user/project',
    projectRuntime: () => undefined
  }
  const state = { sshConnectionStates: new Map(), sshStateByEnvironment: new Map() }
  expect(resolveHostPlatform(state, statuses, target).kind).toBe('withheld')

  await probeLinuxHost()

  expect(resolveHostPlatform(state, statuses, target)).toMatchObject({
    kind: 'known',
    platform: 'linux',
    hostKind: 'runtime'
  })
  // A cached status is not an owned status snapshot and must not add runtime-id request pins.
  expect(runtimeHostStatusEntry(statuses, environmentId)).toBeUndefined()
  // Ordinary paired hosts still require their own recorded status evidence.
  markRuntimeEnvironmentCompatible(
    'ordinary-paired-host',
    createCompatibleRuntimeStatusResponse().result
  )
  expect(runtimeHostStatusEntry(statuses, 'ordinary-paired-host')).toBeUndefined()
  expect(
    resolveHostPlatform(state, statuses, {
      ...target,
      host: parseExecutionHostId(toRuntimeExecutionHostId('ordinary-paired-host'))
    }).kind
  ).toBe('withheld')
  // Explicit owner evidence has precedence over a compatibility probe.
  const recordedStatuses = new Map([[environmentId, { status: null, checkedAt: 1 }]])
  expect(resolveHostPlatform(state, recordedStatuses, target).kind).toBe('withheld')
  clearRuntimeCompatibilityCache(environmentId)
  expect(resolveHostPlatform(state, statuses, target).kind).toBe('withheld')
})
