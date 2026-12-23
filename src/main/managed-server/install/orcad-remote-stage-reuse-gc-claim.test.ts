// A zero-wait sweep that meets a cleanup claim must not reuse the slot (GC may be deleting it),
// and must not fail the connect either: it takes the full lock wait instead.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { acquireInstallLockOrReuse } from './orcad-remote-stage-reuse'
import type * as GcClaim from './remote-install-gc-claim'
import { waitForRelayGcClaimRelease } from './remote-install-gc-claim'
import { ORCAD_INSTALL_MODEL } from './remote-install-model'
import type * as VersionedInstall from './remote-versioned-install'
import { isRemoteInstallComplete } from './remote-versioned-install'

vi.mock('./remote-install-gc-claim', async (importOriginal) => ({
  ...(await importOriginal<typeof GcClaim>()),
  // No claim unless a test says otherwise.
  waitForRelayGcClaimRelease: vi.fn(async () => {})
}))

vi.mock('./remote-versioned-install', async (importOriginal) => ({
  ...(await importOriginal<typeof VersionedInstall>()),
  // The slot looks complete, so only the claim stands between the sweep and a reuse.
  isRemoteInstallComplete: vi.fn(async () => true)
}))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const dirs: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function sweep(remoteDir: string, onLockState = vi.fn()) {
  const conn = createLocalOrcadHostTransport()
  return acquireInstallLockOrReuse({
    conn,
    probeConn: conn,
    remoteDir,
    host: getRemoteHostPlatform('linux-x64'),
    installModel: ORCAD_INSTALL_MODEL,
    lockOptions: {},
    reuseOnlySweep: true,
    onLockState
  })
}

function slotDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'stage-reuse-gc-claim-'))
  dirs.push(root)
  const slot = join(root, 'orcad-1.0.0')
  mkdirSync(slot)
  return slot
}

describeOnPosix('acquireInstallLockOrReuse with a cleanup claim', () => {
  it('takes the full lock wait, not a reuse, when the sweep’s claim wait runs out', async () => {
    // The sweep's claim wait hits its deadline; the full wait then sees the claim cleared.
    vi.mocked(waitForRelayGcClaimRelease).mockImplementationOnce(
      async (_conn, _dir, _host, _signal, wait) => {
        throw wait?.busyError?.() ?? new Error('no busy error')
      }
    )
    const onLockState = vi.fn()

    await expect(sweep(slotDir(), onLockState)).resolves.toBe('acquired-for-install')
    expect(isRemoteInstallComplete).not.toHaveBeenCalled()
    expect(waitForRelayGcClaimRelease).toHaveBeenCalledTimes(2)
    expect(onLockState.mock.calls).toEqual([[false], [true], [false]])
  })

  it('checks the claim in the reuse probe after a plain busy lock', async () => {
    const slot = slotDir()
    // Another install holds a fresh lock, so the zero-wait sweep reports plain busy.
    mkdirSync(join(slot, RELAY_INSTALL_LOCK_NAME))

    await expect(sweep(slot)).resolves.toBe('reused')
    expect(isRemoteInstallComplete).toHaveBeenCalledWith(
      expect.anything(),
      ORCAD_INSTALL_MODEL,
      slot,
      expect.anything(),
      expect.objectContaining({ checkGcClaim: true })
    )
  })

  it('reports a held claim through the lock wait’s progress', async () => {
    vi.mocked(waitForRelayGcClaimRelease).mockImplementationOnce(
      async (_conn, _dir, _host, _signal, wait) => {
        wait?.onClaimed?.(42_000)
      }
    )
    const onWait = vi.fn()
    const conn = createLocalOrcadHostTransport()

    await expect(
      acquireInstallLockOrReuse({
        conn,
        probeConn: conn,
        remoteDir: slotDir(),
        host: getRemoteHostPlatform('linux-x64'),
        installModel: ORCAD_INSTALL_MODEL,
        lockOptions: { onWait },
        reuseOnlySweep: false,
        onLockState: () => {}
      })
    ).resolves.toBe('acquired-for-install')
    expect(onWait.mock.calls).toEqual([[{ takeoverInMs: null, givesUpInMs: 42_000 }]])
  })
})
