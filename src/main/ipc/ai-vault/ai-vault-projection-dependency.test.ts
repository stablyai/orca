import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { scanRuntimeAiVaultSessions } from '../../ai-vault/runtime-hosts/runtime-session-scanner'
import { listResult } from '../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import {
  addEnvironmentFromPairingCode,
  updateEnvironmentFromPairingCode
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { advanceRuntimeEnvironmentTransportGeneration } from '../runtime-environments/connections/runtime-environment-transport-generation'
import { captureRuntimeAiVaultProjectionDependency as capture } from './ai-vault-projection-dependency'

vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async () => ({ ok: true, result: listResult() })
}))

it('keeps distro histories separate while pinning them to the Windows pairing', async ({
  onTestFinished
}) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-vault-'))
  onTestFinished(() => removeTempDirs([root]))
  const pairingCode = encodePairingOffer({
    v: 2,
    endpoint: 'wss://server.example/runtime',
    publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
    deviceToken: 'device-token'
  })
  const { id } = await addEnvironmentFromPairingCode(root, {
    name: 'Windows',
    pairingCode,
    now: 100
  })
  const distro = (hostEnvironmentId: string) =>
    toRelayedWslHostEnvironmentId({ pairedEnvironmentId: id, hostEnvironmentId })
  const ubuntu = distro('wsl:ubuntu')
  const debian = distro('wsl:debian')
  const read = async (hosts: string[]) => {
    const dependency = await capture(hosts, () => root)
    onTestFinished(dependency.release)
    return dependency
  }
  const local = await read([])
  const direct = await read([id])
  const both = await read([ubuntu, debian])
  await expect(read(['relayed-wsl:missing:wsl%3Aubuntu'])).rejects.toThrow(
    'Unknown environment: missing'
  )
  await expect(read(['relayed-wsl:bad:%ZZ'])).rejects.toThrow(
    'Unknown environment: relayed-wsl:bad:%ZZ'
  )
  expect(both.forHost(ubuntu).key).toBe((await read([ubuntu])).key)
  expect(both.forHost(ubuntu).key).not.toBe(both.forHost(debian).key)
  expect(direct.isCurrent()).toBe(true)
  await updateEnvironmentFromPairingCode(root, id, { pairingCode, now: 200 })
  const fresh = await read([ubuntu, debian, id])
  expect(both.forHost(ubuntu).isCurrent()).toBe(false)
  expect(both.forHost(debian).isCurrent()).toBe(false)
  expect(direct.isCurrent()).toBe(false)
  const result = await scanRuntimeAiVaultSessions(root, ubuntu, {})
  expect(result.sessions[0]).toMatchObject({
    executionHostId: `runtime:${encodeURIComponent(ubuntu)}`,
    hostPairingRevision: 200
  })
  advanceRuntimeEnvironmentTransportGeneration(id)
  expect(fresh.forHost(ubuntu).isCurrent()).toBe(false)
  expect(local.isCurrent()).toBe(true)
})
