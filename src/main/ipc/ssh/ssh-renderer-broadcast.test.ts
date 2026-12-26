import { afterEach, expect, it } from 'vitest'
import { admitSshConnectionStateForAuthorityReconciliation } from '../../../shared/remote-runtime/ssh/ssh-retained-payload-admission'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import type { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import { setSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { setConnectionManager } from './ssh-ipc-context'
import { getPublicSshState } from './ssh-renderer-broadcast'

afterEach(() => {
  setConnectionManager(null)
  setSshTargetRegistryStore(null)
})

/** The server named to the window, after the preload admitted the state. */
function serverOfUnmovedProjects(orcadFence: SshTarget['orcadFence']): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the state reads only the fence.
  setSshTargetRegistryStore({
    getTarget: () => ({ id: 'ssh-1', orcadFence })
  } as unknown as SshConnectionStore)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getState is read.
  setConnectionManager({
    getState: () => ({
      targetId: 'ssh-1',
      status: 'disconnected',
      error: null,
      reconnectAttempt: 0
    })
  } as unknown as SshConnectionManager)
  return admitSshConnectionStateForAuthorityReconciliation(getPublicSshState('ssh-1'), 'ssh-1')
    ?.unmovedProjectsServerId
}

it('tells the window which server a host with unmoved projects belongs to', () => {
  expect(
    serverOfUnmovedProjects({ environmentId: 'env-1', sourceChangedAt: '2026-01-01T00:00:00.000Z' })
  ).toBe('env-1')
  expect(serverOfUnmovedProjects({ environmentId: 'env-1' })).toBeUndefined()
})
