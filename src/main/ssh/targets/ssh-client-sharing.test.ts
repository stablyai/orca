import { afterEach, expect, it } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { sshTargetIdSharedWithClients } from './ssh-client-sharing'
import type { SshConnectionStore } from './ssh-connection-store'
import { setSshTargetRegistryStore } from './ssh-target-registry'

const SERVER = { id: 'env-1', orcadDeployment: { sshTargetId: 'ssh-1' } }

function saveTarget(fields: Partial<SshTarget>): void {
  const target: SshTarget = {
    id: 'ssh-1',
    label: 'vm',
    host: 'vm',
    port: 22,
    username: 'dev',
    orcadFence: { environmentId: 'env-1' },
    ...fields
  }
  const store: Pick<SshConnectionStore, 'getTarget'> = {
    getTarget: (id) => (id === target.id ? target : undefined)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the function under test reads only getTarget.
  setSshTargetRegistryStore(store as SshConnectionStore)
}

afterEach(() => setSshTargetRegistryStore(null))

// Security: relaying a host hands every paired desktop and browser a shell on it.
it('shares an SSH host with paired clients only while its owner turned that on', () => {
  saveTarget({})
  expect(sshTargetIdSharedWithClients(SERVER)).toBeNull()
  saveTarget({ relayToPairedClients: false })
  expect(sshTargetIdSharedWithClients(SERVER)).toBeNull()
  saveTarget({ relayToPairedClients: true })
  expect(sshTargetIdSharedWithClients(SERVER)).toBe('ssh-1')
  // An environment the host is no longer bound to, or one that is no SSH host's server.
  expect(sshTargetIdSharedWithClients({ ...SERVER, id: 'env-old' })).toBeNull()
  expect(sshTargetIdSharedWithClients({ id: 'env-1' })).toBeNull()
})
