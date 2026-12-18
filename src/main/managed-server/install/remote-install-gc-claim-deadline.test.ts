// A GC-claim wait whose probe never answers usably must end at its deadline, not spin forever and
// hold every connect queued behind the install it belongs to.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { RelayGcClaimBusyError, waitForRelayGcClaimRelease } from './remote-install-gc-claim'
import { RemoteInstallLockBusyError } from './remote-install-lock'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const host = getRemoteHostPlatform('linux-x64')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Every command answers with neither LOCKED nor OPEN (nor a steal's OK): an unusable probe. */
function unreadableHost(): OrcadHostTransport {
  const base = createLocalOrcadHostTransport()
  return Object.create(base, {
    exec: { value: (_command: string, options?: object) => base.exec('echo UNREADABLE', options) },
    execWithClosedStdin: { value: undefined }
  })
}

function relayDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gc-claim-deadline-'))
  dirs.push(dir)
  return dir
}

describeOnPosix('GC-claim wait deadline', () => {
  it('ends an unreadable claim wait once its deadline has passed, after one real attempt', async () => {
    // A deadline already past: one probe and one steal, then the wait ends instead of polling.
    await expect(
      waitForRelayGcClaimRelease(unreadableHost(), relayDir(), host, undefined, { deadlineAt: 0 })
    ).rejects.toBeInstanceOf(RelayGcClaimBusyError)
  })

  it('throws the caller’s busy error at the deadline (the install lock reports busy)', async () => {
    await expect(
      waitForRelayGcClaimRelease(unreadableHost(), relayDir(), host, undefined, {
        deadlineAt: 0,
        busyError: () => new RemoteInstallLockBusyError('/slot/.install-lock', 0)
      })
    ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
  })

  it('reports the held claim with the time left before it gives up', async () => {
    const onClaimed = vi.fn()
    await expect(
      waitForRelayGcClaimRelease(unreadableHost(), relayDir(), host, undefined, {
        deadlineAt: 0,
        onClaimed
      })
    ).rejects.toBeInstanceOf(RelayGcClaimBusyError)
    expect(onClaimed.mock.calls).toEqual([[0]])
  })
})
