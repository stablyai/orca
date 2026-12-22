import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import type * as InstallLockModule from '../install/remote-install-lock'
import type * as RuntimeControlModule from '../install/orcad-remote-runtime-control'
import type * as FenceScopeModule from './orcad-activation-fence-scope'
import { shortOrcadActivationFailureReason } from './orcad-activation-failure-note'
import { withOrcadActivationLock } from './orcad-activation-lock'
import { recoverInterruptedOrcadActivation } from './orcad-activation-recovery'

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
vi.mock('../install/orcad-remote-runtime-control', async (original) => ({
  ...(await original<typeof RuntimeControlModule>()),
  execOrcadRemote: async (_target: unknown, command: string) => {
    if (command.includes('echo RELEASED')) {
      remote.fenceFree = true
      return 'RELEASED'
    }
    return remote.fenceFree ? 'OPEN' : 'LOCKED'
  }
}))
vi.mock('./orcad-activation-transaction-store', () => ({
  readOrcadActivationTransaction: async () => (remote.journal ? { operation: 'activate' } : null),
  writeOrcadActivationTransaction: async () => undefined
}))
vi.mock('./orcad-held-fence-tokens', () => ({
  rememberHeldOrcadFence: () => undefined,
  forgetHeldOrcadFence: () => undefined
}))
vi.mock('./orcad-activation-fence-scope', async (original) => ({
  ...(await original<typeof FenceScopeModule>()),
  runWithOrcadFence: async <T>(_fence: unknown, run: () => Promise<T>) => await run()
}))

function slotFor(id: string) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: execOrcadRemote is mocked; only the target is read.
    conn: { getTarget: () => ({ kind: 'wsl', id, distro: id, label: id }) } as OrcadHostTransport,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: '/home/u'
  }
}

/** A run whose host step dropped mid-activation: the fence stays held and fresh. */
function lostConnection(message: string): Error {
  return Object.assign(new Error(message), { sshChannelCloseConfirmed: false })
}

async function busyReason(slot: ReturnType<typeof slotFor>): Promise<string> {
  const result = await recoverInterruptedOrcadActivation({
    ...slot,
    nodePath: '/usr/bin/node',
    userDataDir: '/home/u/.orca',
    bindHost: '127.0.0.1',
    port: 7777
  })
  expect(result).toMatchObject({
    outcome: 'pending',
    code: 'orcad_recovery_transaction_still_fresh'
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
      withOrcadActivationLock(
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
    await withOrcadActivationLock(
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
      withOrcadActivationLock(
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
      withOrcadActivationLock(
        slot,
        async () => {
          throw lostConnection('awk: command not found')
        },
        () => 'held'
      )
    ).rejects.toThrow()
    remote.fenceFree = true
    await withOrcadActivationLock(
      slot,
      async (control) => {
        control.retain()
        return 'served'
      },
      () => 'held'
    )
    expect(await busyReason(slot)).not.toContain('last activation')
  })

  // The quoted command alone is longer than the note (#77563).
  it('keeps what a failed remote command printed, not the command', () => {
    const output = 'mkdir: /srv/orca: Permission denied'
    const launch = `orcad_sd=${'x'.repeat(5_000)}`
    expect(shortOrcadActivationFailureReason(sshCommandExitError(launch, 1, '', output))).toBe(
      `A remote command failed (exit 1): ${output}`
    )
    expect(shortOrcadActivationFailureReason(sshCommandExitError('true', 1, ''))).toBe(
      'Command "true" failed (exit 1):'
    )
  })

  // OpenSSH 10 prints this for a server without post-quantum key exchange, ahead of the host's stderr.
  it('skips the warnings system SSH prints before the host error', () => {
    const output = [
      '** WARNING: connection is not using a post-quantum key exchange algorithm.',
      '** The server may need to be upgraded. See https://openssh.com/pq.html',
      'mkdir: /srv/orca: Permission denied'
    ].join('\n')
    expect(shortOrcadActivationFailureReason(sshCommandExitError('launch', 1, '', output))).toBe(
      'A remote command failed (exit 1): mkdir: /srv/orca: Permission denied'
    )
  })

  it('escapes control characters the host printed', () => {
    const output = 'mkdir: \u001b[2J\u001b]0;title\u0007: Permission denied'
    expect(shortOrcadActivationFailureReason(sshCommandExitError('launch', 1, '', output))).toBe(
      'A remote command failed (exit 1): mkdir: \\x1b[2J\\x1b]0;title\\x07: Permission denied'
    )
  })

  it('redacts a private key that ends the output', () => {
    const output = ['-----BEGIN OPENSSH PRIVATE KEY-----', 'c2VjcmV0LWtleS1ib2R5'].join('\n')
    expect(
      shortOrcadActivationFailureReason(sshCommandExitError('launch', 1, '', output))
    ).not.toContain('c2VjcmV0LWtleS1ib2R5')
  })

  it('keeps only a short, redacted first line', () => {
    const token = `ghp_${'a'.repeat(36)}`
    const reason = shortOrcadActivationFailureReason(
      new Error(`clone failed with ${token} and password=hunter2 ${'x'.repeat(400)}\nstack`)
    )
    expect(reason).not.toContain(token)
    expect(reason).not.toContain('hunter2')
    expect(reason).not.toContain('stack')
    expect(reason.length).toBeLessThanOrEqual(241)
  })
})
