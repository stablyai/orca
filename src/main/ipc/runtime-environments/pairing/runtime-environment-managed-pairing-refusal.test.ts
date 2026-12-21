import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { addEnvironmentFromPairingCode } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentConnectionPairingKey } from '../connections/runtime-environment-capability-evidence'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { handleManagedSharedControlRefusal } from './runtime-environment-managed-pairing-refusal'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function addAccessLinkServer(): Promise<{ userDataPath: string; key: string; id: string }> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-access-link-refused-'))
  dirs.push(userDataPath)
  const environment = await addEnvironmentFromPairingCode(userDataPath, {
    name: 'Desk',
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:9',
      publicKeyB64: Buffer.alloc(32, 7).toString('base64'),
      deviceToken: 'token-current'
    })
  })
  const key = runtimeEnvironmentConnectionPairingKey(
    getPreferredPairedRuntimeConnection(environment)
  )
  return { userDataPath, key, id: environment.id }
}

describe('a user-paired server refusing this computer', () => {
  it('stops retrying and blocks only for the pairing it refused', async () => {
    const stale = await addAccessLinkServer()
    // A socket from an earlier pairing refuses after the user re-paired.
    await expect(
      handleManagedSharedControlRefusal(stale.userDataPath, stale.id, 'earlier-pairing')
    ).resolves.toBe('stop')
    expect(getRuntimeEnvironmentStatusSnapshot(stale.id)?.verification).not.toBe('blocked')

    const current = await addAccessLinkServer()
    await expect(
      handleManagedSharedControlRefusal(current.userDataPath, current.id, current.key)
    ).resolves.toBe('stop')
    expect(getRuntimeEnvironmentStatusSnapshot(current.id)).toMatchObject({
      verification: 'blocked',
      blockedReason: 'access-revoked'
    })
  })
})
