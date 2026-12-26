// A distro replaced under the same name kept the old server's pairing, so its new server
// read as a foreign port and neither Connect nor Move to host could reach it.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import * as core from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import {
  addEnvironmentFromPairingCode,
  resolveEnvironmentPairingOffer
} from '../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../../shared/remote-runtime/pairing/pairing'
import { pinWslHostLinuxUsers } from '../orcad/wsl-orcad-host-user'
import { WslDistroReplacedError } from '../orcad/wsl-orcad-replaced-distro'
import {
  DeployWentOnError,
  ENVIRONMENT_ID,
  NEW_GUID,
  NEW_KEY,
  OLD_GUID,
  OLD_KEY,
  offer,
  replacedDistroConnectRig,
  seedOldDistroHost,
  type ReplacedDistroRig
} from './wsl-host-replaced-distro.test-support'
import { findPairedWslAccount } from './wsl-host-account-migration'

const storeFaults = vi.hoisted(() => ({ refusePairingSave: false }))
// The worker-backed store runs its operations in-process, on the test's profile.
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store',
  async () => {
    const ops =
      await import('../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations')
    return {
      findWslHostDeployment: async (...args: Parameters<typeof ops.findWslHostDeployment>) =>
        ops.findWslHostDeployment(...args),
      refreshWslHostPairing: async (...args: Parameters<typeof ops.refreshWslHostPairing>) => {
        if (storeFaults.refusePairingSave) {
          throw new Error('disk full')
        }
        return ops.refreshWslHostPairing(...args)
      },
      setWslHostDistroId: async (...args: Parameters<typeof ops.setWslHostDistroId>) =>
        ops.setWslHostDistroId(...args),
      setWslHostPendingStop: async (...args: Parameters<typeof ops.setWslHostPendingStop>) =>
        ops.setWslHostPendingStop(...args)
    }
  }
)
// Add's SSH-conflict check lists the saved servers from the same in-process store.
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', async (actual) => {
  const ops =
    await import('../../../shared/remote-runtime/host-store/runtime-environment-store-operations')
  return {
    ...(await actual<object>()),
    listEnvironments: async (...args: Parameters<typeof ops.listEnvironments>) =>
      ops.listEnvironments(...args)
  }
})
// #49180's account search reads the distro; here it finds no other account holding the key.
vi.mock('./wsl-host-account-migration', () => ({
  findPairedWslAccount: vi.fn(async () => null),
  connectAsPairedWslAccount: vi.fn()
}))

const fresh = { registry: NEW_GUID, server: 'fresh' } as const

describe('Connect on a distro the registry shows replaced', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-replaced-'))
    vi.mocked(findPairedWslAccount).mockClear()
    storeFaults.refusePairingSave = false
  })
  afterEach(async () => {
    pinWslHostLinuxUsers([])
    await removeTempDirs([userDataPath])
  })

  /** The user's click unless `automatic`; the host as `seed` saved it. */
  function connectWith(
    rig: ReplacedDistroRig,
    {
      automatic = false,
      seed = {}
    }: { automatic?: boolean; seed?: Parameters<typeof seedOldDistroHost>[1] } = {}
  ) {
    seedOldDistroHost(userDataPath, seed)
    const built = replacedDistroConnectRig(userDataPath, rig)
    const request = automatic ? { noBoot: true } : { noBoot: true, acceptReplacedDistro: true }
    return { ...built, connected: built.connect(request) }
  }
  const record = () => core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)
  const triedKeys = (deploys: { pairedOffer?: { publicKeyB64: string } | null }[]) =>
    deploys.map((options) => options.pairedOffer?.publicKeyB64 ?? null)
  const unchanged = () =>
    expect(record()).toMatchObject({ distroId: OLD_GUID, pairingPublicKeyB64: OLD_KEY })

  it('pairs the new server, without booting, and records the new GUID and key', async () => {
    const { connected, deploys, running, pairingChanged, manager } = connectWith(fresh)
    await connected
    expect(running).toHaveBeenCalled()
    // The old pin is tried first and refused; only then does the new server pair afresh.
    expect(triedKeys(deploys)).toEqual([OLD_KEY, null])
    expect(parsePairingCode(manager.get('Ubuntu')!.pairingOffer)?.publicKeyB64).toBe(NEW_KEY)
    expect(record()).toMatchObject({ distroId: NEW_GUID, pairingPublicKeyB64: NEW_KEY })
    expect(resolveEnvironmentPairingOffer(userDataPath, ENVIRONMENT_ID).publicKeyB64).toBe(NEW_KEY)
    expect(pairingChanged).toHaveBeenCalledWith(ENVIRONMENT_ID)
  })

  it('keeps a restored backup’s own pairing and records the new GUID', async () => {
    const { connected, deploys } = connectWith({ registry: NEW_GUID, server: 'restored' })
    await connected
    expect(triedKeys(deploys)).toEqual([OLD_KEY])
    expect(record()).toMatchObject({ distroId: NEW_GUID, pairingPublicKeyB64: OLD_KEY })
  })

  it('never pairs afresh for a connect the user did not ask for', async () => {
    const { connected, deploys } = connectWith(fresh, { automatic: true })
    await expect(connected).rejects.toThrow(/another Orca/)
    expect(triedKeys(deploys)).toEqual([OLD_KEY])
    unchanged()
  })

  it.each([
    ['the GUID did not change', { registry: OLD_GUID }],
    ['the registry read nothing', { registry: null }],
    ['the registry read failed', { registry: new Error('reg.exe failed') }]
  ])('keeps the pinned check when %s', async (_case, registry) => {
    const { connected, deploys } = connectWith({ ...fresh, ...registry })
    await expect(connected).rejects.toThrow(/another Orca/)
    expect(triedKeys(deploys)).toEqual([OLD_KEY])
    unchanged()
  })

  it('refuses, as an Add does, a distro whose new server another Orca reaches over SSH', async () => {
    seedOldDistroHost(userDataPath)
    addEnvironmentFromPairingCode(userDataPath, {
      name: 'Build box (SSH)',
      pairingCode: encodePairingOffer(offer(NEW_KEY, 7100, 'ssh-token'))
    })
    const built = replacedDistroConnectRig(userDataPath, fresh)
    await expect(built.connect({ noBoot: true, acceptReplacedDistro: true })).rejects.toThrow(
      /Build box/
    )
    expect(triedKeys(built.deploys)).toEqual([OLD_KEY])
    unchanged()
  })

  it('keeps the old GUID when the new pairing could not be saved', async () => {
    seedOldDistroHost(userDataPath)
    const built = replacedDistroConnectRig(userDataPath, fresh)
    storeFaults.refusePairingSave = true
    await expect(built.connect({ noBoot: true, acceptReplacedDistro: true })).rejects.toThrow(
      /couldn't save its pairing/
    )
    unchanged()
  })

  // The guest's commands run in the local sh.
  it.skipIf(process.platform === 'win32').each([
    ['without a click', 'another key', NEW_KEY, NEW_GUID, WslDistroReplacedError],
    ['without a click', 'no server', null, NEW_GUID, WslDistroReplacedError],
    ['without a click', 'a restored backup’s key', OLD_KEY, NEW_GUID, DeployWentOnError],
    ['without a click', 'an unreadable registry id', null, null, DeployWentOnError],
    ['by the user’s Connect', 'another key', NEW_KEY, NEW_GUID, DeployWentOnError],
    ['by the user’s Connect', 'no server', null, NEW_GUID, DeployWentOnError]
  ])('%s, a distro with %s', async (who, _what, key, registry, outcome) => {
    const guestHome = join(userDataPath, 'guest')
    mkdirSync(join(guestHome, '.orca'), { recursive: true })
    if (key) {
      const keyFile = join(guestHome, '.orca', 'orca-e2ee-keypair.json')
      writeFileSync(keyFile, JSON.stringify({ publicKeyB64: key }))
    }
    pinWslHostLinuxUsers([{ distro: 'Ubuntu', linuxUser: 'root' }])
    const automatic = who === 'without a click'
    const { connected } = connectWith({ registry, server: 'fresh', guestHome }, { automatic })
    await expect(connected).rejects.toBeInstanceOf(outcome)
    unchanged()
  })
})
