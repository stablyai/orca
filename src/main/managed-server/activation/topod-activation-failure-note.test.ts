import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { TopodHostTransport } from '../install/topod-host-transport'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import type * as InstallLockModule from '../install/remote-install-lock'
import type * as RuntimeControlModule from '../install/topod-remote-runtime-control'
import type * as FenceScopeModule from './topod-activation-fence-scope'
import { shortTopodActivationFailureReason } from './topod-activation-failure-note'
import { withTopodActivationLock } from './topod-activation-lock'
import { recoverInterruptedTopodActivation } from './topod-activation-recovery'

const remote = vi.hoisted(() => ({ fenceFree: true, journal: false }))

vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (_conn: unknown, lockRoot: string) => {
    if (!remote.fenceFree) {
      throw new RemoteInstallLockBusyError(lockRoot, 0)
    }
    remote.fenceFree = false
  }
}))
vi.mock('../install/topod-remote-runtime-control', async (original) => ({
  ...(await original<typeof RuntimeControlModule>()),
  execTopodRemote: async (_target: unknown, command: string) => {
    if (command.includes('echo RELEASED')) {
      remote.fenceFree = true
      return 'RELEASED'
    }
    return remote.fenceFree ? 'OPEN' : 'LOCKED'
  }
}))
vi.mock('./topod-activation-transaction-store', () => ({
  readTopodActivationTransaction: async () => (remote.journal ? { operation: 'activate' } : null),
  writeTopodActivationTransaction: async () => undefined
}))
vi.mock('./topod-held-fence-tokens', () => ({
  rememberHeldTopodFence: () => undefined,
  forgetHeldTopodFence: () => undefined
}))
vi.mock('./topod-activation-fence-scope', async (original) => ({
  ...(await original<typeof FenceScopeModule>()),
  runWithTopodFence: async <T>(_fence: unknown, run: () => Promise<T>) => await run()
}))

function slotFor(id: string) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: execTopodRemote is mocked; only the target is read.
    conn: { getTarget: () => ({ kind: 'wsl', id, distro: id, label: id }) } as TopodHostTransport,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: '/home/u'
  }
}

/** A run whose host step dropped mid-activation: the fence stays held and fresh. */
function lostConnection(message: string): Error {
  return Object.assign(new Error(message), { sshChannelCloseConfirmed: false })
}

async function busyReason(slot: ReturnType<typeof slotFor>): Promise<string> {
  const result = await recoverInterruptedTopodActivation({
    ...slot,
    nodePath: '/usr/bin/node',
    userDataDir: '/home/u/.topo',
    bindHost: '127.0.0.1',
    port: 7777
  })
  expect(result).toMatchObject({
    outcome: 'pending',
    code: 'topod_recovery_transaction_still_fresh'
  })
  return 'reason' in result ? result.reason : ''
}

describe('a fence left by this desktop failed activation', () => {
  beforeEach(() => {
    remote.fenceFree = true
    remote.journal = true
  })

  it('names the failure behind "may still be working", until an activation settles', async () => {
    const slot = slotFor('Fedora')
    await expect(
      withTopodActivationLock(
        slot,
        async () => {
          throw lostConnection('awk: command not found\n    at stack frame (secret.js:1)')
        },
        () => 'held'
      )
    ).rejects.toThrow('awk')

    const reason = await busyReason(slot)
    expect(reason).toContain('may still be working')
    expect(reason).toContain('The last activation from this desktop failed: awk: command not found')
    expect(reason).not.toContain('stack frame')
    // Another host's fence says nothing about this one's failure.
    expect(await busyReason(slotFor('Ubuntu'))).not.toContain('last activation')

    remote.fenceFree = true
    await withTopodActivationLock(
      slot,
      async () => 'served',
      () => 'held'
    )
    remote.fenceFree = false
    expect(await busyReason(slot)).not.toContain('last activation')
  })

  it('forgets the failure once this desktop releases its fence, even after failing again', async () => {
    const slot = slotFor('Fedora')
    const fail = (error: Error) =>
      withTopodActivationLock(
        slot,
        async () => {
          throw error
        },
        () => 'held'
      )
    await expect(fail(lostConnection('awk: command not found'))).rejects.toThrow()
    remote.fenceFree = true
    // A confirmed failure releases the fence; a busy fence afterwards is another desktop's run.
    await expect(fail(new Error('readiness timed out'))).rejects.toThrow()
    expect(remote.fenceFree).toBe(true)
    remote.fenceFree = false
    expect(await busyReason(slot)).not.toContain('last activation')
  })

  it('forgets the failure once a run succeeds, even with its fence retained', async () => {
    const slot = slotFor('Fedora')
    await expect(
      withTopodActivationLock(
        slot,
        async () => {
          throw lostConnection('awk: command not found')
        },
        () => 'held'
      )
    ).rejects.toThrow()
    remote.fenceFree = true
    await withTopodActivationLock(
      slot,
      async (control) => {
        control.retain()
        return 'served'
      },
      () => 'held'
    )
    expect(await busyReason(slot)).not.toContain('last activation')
  })

  it('keeps only a short, redacted first line', () => {
    const token = `ghp_${'a'.repeat(36)}`
    const reason = shortTopodActivationFailureReason(
      new Error(`clone failed with ${token} and password=hunter2 ${'x'.repeat(400)}\nstack`)
    )
    expect(reason).not.toContain(token)
    expect(reason).not.toContain('hunter2')
    expect(reason).not.toContain('stack')
    expect(reason.length).toBeLessThanOrEqual(241)
  })
})
