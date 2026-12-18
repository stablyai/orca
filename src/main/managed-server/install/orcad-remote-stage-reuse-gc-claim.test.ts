// A zero-wait sweep whose cleanup-claim wait ran out must not reuse the slot: GC may be deleting it.
import { describe, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { acquireInstallLockOrReuse } from './orcad-remote-stage-reuse'
import {
  RemoteInstallLockBusyError,
  RemoteInstallLockGcClaimBusyError
} from './remote-install-lock'
import type * as GcClaim from './remote-install-gc-claim'
import { ORCAD_INSTALL_MODEL } from './remote-install-model'
import type * as VersionedInstall from './remote-versioned-install'
import { isRemoteInstallComplete } from './remote-versioned-install'

vi.mock('./remote-install-gc-claim', async (importOriginal) => ({
  ...(await importOriginal<typeof GcClaim>()),
  // The claim is still held when its wait runs out.
  waitForRelayGcClaimRelease: vi.fn(
    async (
      _conn: unknown,
      _dir: unknown,
      _host: unknown,
      _signal: unknown,
      wait?: { busyError?: () => Error }
    ) => {
      throw wait?.busyError?.() ?? new Error('no busy error')
    }
  )
}))

vi.mock('./remote-versioned-install', async (importOriginal) => ({
  ...(await importOriginal<typeof VersionedInstall>()),
  // The slot looks complete, so only the claim error stands between the sweep and a reuse.
  isRemoteInstallComplete: vi.fn(async () => true)
}))

describe('acquireInstallLockOrReuse at the cleanup-claim deadline', () => {
  it('rethrows the claim-busy error instead of reusing the slot', async () => {
    // Never reached: the claim wait is the first thing the lock does.
    const conn = createLocalOrcadHostTransport()
    const onLockState = vi.fn()
    const result = acquireInstallLockOrReuse({
      conn,
      probeConn: conn,
      remoteDir: '/home/u/.orca/orcad/1.0.0',
      host: getRemoteHostPlatform('linux-x64'),
      installModel: ORCAD_INSTALL_MODEL,
      lockOptions: {},
      reuseOnlySweep: true,
      onLockState
    })

    await expect(result).rejects.toBeInstanceOf(RemoteInstallLockGcClaimBusyError)
    await expect(result).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
    await expect(result).rejects.toThrow(/relay cleanup claim/)
    expect(isRemoteInstallComplete).not.toHaveBeenCalled()
    expect(onLockState).not.toHaveBeenCalled()
  })
})
