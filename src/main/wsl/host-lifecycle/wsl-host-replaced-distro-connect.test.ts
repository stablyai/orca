// R38 QA: a distro replaced under the same name kept the old server's pairing, so its new server
// read as a foreign port and neither Connect nor Move to host could reach it.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import * as core from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import { resolveEnvironmentPairingOffer } from '../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import {
  ENVIRONMENT_ID,
  NEW_GUID,
  NEW_KEY,
  OLD_GUID,
  OLD_KEY,
  replacedDistroConnectRig,
  seedOldDistroHost
} from './wsl-host-replaced-distro.test-support'

// The worker-backed store runs its operations in-process here, on the test's profile.
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store', async () =>
  (await import('./wsl-host-replaced-distro.test-support')).inProcessWslHostStore()
)

describe('Connect on a distro the registry shows replaced', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-replaced-'))
    seedOldDistroHost(userDataPath)
  })
  afterEach(async () => await removeTempDirs([userDataPath]))

  function connectWith(registryGuid: string, server: 'fresh' | 'restored' = 'fresh') {
    const rig = replacedDistroConnectRig(userDataPath, registryGuid, server)
    return { ...rig, connected: rig.connect({ noBoot: true }) }
  }

  it('pairs the new server, without booting, and records the new GUID and key', async () => {
    const { connected, deploys, running, pairingChanged, manager } = connectWith(NEW_GUID)
    await connected
    expect(running).toHaveBeenCalled()
    // The old pin is tried first and refused; only then does the new server pair afresh.
    expect(deploys.map((options) => options.pairedOffer?.publicKeyB64 ?? null)).toEqual([
      OLD_KEY,
      null
    ])
    expect(parsePairingCode(manager.get('Ubuntu')!.pairingOffer)?.publicKeyB64).toBe(NEW_KEY)
    expect(core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)).toMatchObject({
      distroId: NEW_GUID,
      pairingPublicKeyB64: NEW_KEY
    })
    expect(resolveEnvironmentPairingOffer(userDataPath, ENVIRONMENT_ID).publicKeyB64).toBe(NEW_KEY)
    expect(pairingChanged).toHaveBeenCalledWith(ENVIRONMENT_ID)
  })

  it('keeps a restored backup’s own pairing and records the new GUID', async () => {
    const { connected, deploys, manager } = connectWith(NEW_GUID, 'restored')
    await connected
    expect(deploys).toHaveLength(1)
    expect(deploys[0]?.pairedOffer?.publicKeyB64).toBe(OLD_KEY)
    expect(parsePairingCode(manager.get('Ubuntu')!.pairingOffer)?.publicKeyB64).toBe(OLD_KEY)
    expect(core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)).toMatchObject({
      distroId: NEW_GUID,
      pairingPublicKeyB64: OLD_KEY
    })
  })

  it('keeps the pinned identity check for a distro whose GUID did not change', async () => {
    const { connected, deploys } = connectWith(OLD_GUID)
    await expect(connected).rejects.toThrow(/not this host’s Orca server|another Orca/)
    expect(deploys[0]?.pairedOffer?.publicKeyB64).toBe(OLD_KEY)
    expect(core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)).toMatchObject({
      distroId: OLD_GUID,
      pairingPublicKeyB64: OLD_KEY
    })
  })
})
