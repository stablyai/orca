// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import {
  environment,
  status
} from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { readBotHostIds, readUpdateNeededBotHosts, setBotHostListing } from './bot-catalog-snapshot'
import { syncBotHostListing } from './bot-host-listing'

const SERVES_BOTS = ['bots.mobile.v1']

function connected(capabilities: string[]): RuntimeEnvironmentStatus {
  return { status: { ...status('runtime'), capabilities }, checkedAt: 1 }
}

beforeEach(() => {
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
})

it('never lists an Orca Cloud workspace or recipe VM, nor asks it for an update', () => {
  const statuses = {
    m4: connected(SERVES_BOTS),
    owned: connected(SERVES_BOTS),
    paired: connected([]),
    vm: connected([])
  }
  syncBotHostListing(
    {
      runtimeEnvironments: [
        environment('m4'),
        { ...environment('owned'), name: 'orca sandbox abcd1234', source: 'ephemeral-vm' },
        { ...environment('paired'), orcaCloudPaired: true },
        { ...environment('vm'), source: 'ephemeral-vm' }
      ],
      folderWorkspaces: [],
      runtimeEnvironmentCatalogHydrated: false,
      runtimeStatusByEnvironmentId: new Map(Object.entries(statuses))
    },
    false
  )
  expect(readBotHostIds()).toEqual(['local', 'runtime:m4'])
  expect(readUpdateNeededBotHosts()).toEqual([])
})
