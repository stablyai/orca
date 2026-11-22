import { describe, expect, it } from 'vitest'
import {
  environment,
  status
} from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { RuntimeEnvironmentStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { botCreateHosts } from './bot-create-hosts'

function connected(): RuntimeEnvironmentStatus {
  return {
    status: { ...status('runtime'), capabilities: [BOTS_CREATE_RUNTIME_CAPABILITY] },
    checkedAt: 1
  }
}

describe('botCreateHosts', () => {
  it('offers this computer and paired servers, never an Orca Cloud workspace or recipe VM', () => {
    const hosts = botCreateHosts({
      runtimeEnvironments: [
        environment('box'),
        { ...environment('owned'), name: 'orca sandbox abcd1234', source: 'ephemeral-vm' },
        { ...environment('paired'), orcaCloudPaired: true },
        { ...environment('vm'), source: 'ephemeral-vm' }
      ],
      sshTargetLabels: new Map(),
      runtimeStatusByEnvironmentId: new Map(
        ['box', 'owned', 'paired', 'vm'].map((id) => [id, connected()])
      )
    })
    expect(hosts.map((host) => host.hostId)).toEqual(['local', 'runtime:box'])
  })
})
