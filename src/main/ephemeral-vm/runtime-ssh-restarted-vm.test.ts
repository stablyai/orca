import { afterEach, expect, it, vi } from 'vitest'
import { SshConnectionManager } from '../ssh/connection/ssh-connection-manager'
import { SshConnectionReconnector } from '../ssh/connection/reconnect/ssh-connection-reconnect'
import type { dialSsh } from '../ssh/connection/ssh-dial'
import { setSshHostAsleepCheck } from '../ssh/connection/ssh-host-sleep-hold'
import { setConnectionManager } from '../ssh/application/ssh-application-context'
import { setSshConnectionManagerResolver } from '../ssh/targets/ssh-target-registry'
import { getRuntimeOwnedSshTargetId } from '../ssh/targets/ssh-target-runtime-ownership'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import { captureRuntimeOwnedSshSession } from './runtime-ssh'

const { closeTunnels, dial } = vi.hoisted(() => ({
  closeTunnels: vi.fn(async () => {}),
  dial: vi.fn<typeof dialSsh>()
}))
vi.mock('../ssh/connection/ssh-dial', () => ({ dialSsh: dial }))
vi.mock('../managed-server/lifecycle/orcad-managed-tunnel', () => ({
  closeOrcadManagedTunnelsForTarget: closeTunnels
}))

const targetId = getRuntimeOwnedSshTargetId('vm')
const target = { id: targetId, label: 'VM', host: 'vm.invalid', port: 22, username: 'fixture' }

/** A host that asks for the passphrase whenever the connection does not already hold it. */
function setup() {
  const asked = vi.fn()
  dial.mockImplementation(async ({ signIn, publishStatus }) => {
    if (signIn.cachedPassphrase === null) {
      asked()
      signIn.cachePassphrase('secret')
    }
    publishStatus('connected')
  })
  const manager = new SshConnectionManager({ onStateChange: () => {} })
  setConnectionManager(manager)
  setSshConnectionManagerResolver(() => manager)
  return { manager, asked }
}

afterEach(() => {
  setConnectionManager(null)
  setSshConnectionManagerResolver(null)
  setSshHostAsleepCheck(null)
  vi.clearAllMocks()
})

it('replaces the session that died with the VM, without asking to sign in again', async () => {
  const { manager, asked } = setup()
  const dead = await manager.connect(target)
  const closeOld = captureRuntimeOwnedSshSession('vm')

  await closeOld()

  expect(closeTunnels).toHaveBeenCalledWith(targetId)
  expect(dead.isDisposed()).toBe(true)
  expect(await manager.connect(target)).not.toBe(dead)
  expect(asked).toHaveBeenCalledTimes(1)
})

it('keeps a session that was dialed while the VM resumed', async () => {
  const { manager } = setup()
  const session = await manager.connect(target)
  const closeOld = captureRuntimeOwnedSshSession('vm')
  await session.reconnect()

  await closeOld()

  expect(closeTunnels).not.toHaveBeenCalled()
  expect(await manager.connect(target)).toBe(session)
})

it('does not leave a session that dropped while its VM slept looking connected', () => {
  let status: SshConnectionStatus = 'connected'
  setSshHostAsleepCheck(() => true)
  const reconnector = new SshConnectionReconnector({
    targetId,
    label: target.label,
    isDisposed: () => false,
    status: () => status,
    isAwaitingCredential: () => false,
    claimGeneration: () => 1,
    currentGeneration: () => 1,
    isCurrentAttempt: () => true,
    attemptConnect: async () => {},
    closeTransportsForReconnect: () => {},
    setReconnectAttempt: () => {},
    setState: (next) => {
      status = next
    }
  })

  reconnector.scheduleReconnect()

  expect(status).toBe('disconnected')
})
