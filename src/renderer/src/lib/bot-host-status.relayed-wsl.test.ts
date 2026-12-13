import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { botHostMachineName } from './bot-host-status'

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'win',
  hostEnvironmentId: 'wsl:Ubuntu'
})
// The host's own status, as read through its machine: no snapshot, since it is no paired server.
const statuses: RuntimeStatuses = new Map([
  [
    RELAYED,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the name read uses only machineName.
    { status: { runtimeId: 'r', machineName: 'devbox' } as RuntimeStatus, checkedAt: 1 }
  ]
])

afterEach(() => setRelayedWslHosts([]))

describe('the computer a WSL host reached through its machine is named by', () => {
  it('is the name the host reports, though no paired-server row lists it', () => {
    setRelayedWslHosts([
      {
        environmentId: RELAYED,
        pairedEnvironmentId: 'win',
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready'
      }
    ])
    expect(
      botHostMachineName(toRuntimeExecutionHostId(RELAYED), { runtimeEnvironments: [] }, statuses)
    ).toBe('devbox')
  })
})
