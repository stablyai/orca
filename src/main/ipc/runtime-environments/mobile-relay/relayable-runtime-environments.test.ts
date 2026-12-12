// @orca-isolated-worker -- uses inline environment store and closes process-wide store owner.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import {
  addEnvironmentFromPairingCode,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { clearEnvironmentListCache } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-list-cache'
import {
  closeEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { setSharedHosts } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { addWslHostEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { findRelayableEnvironment } from './relayable-runtime-environments'

const hoisted = vi.hoisted(
  (): { wslGateOpen: boolean; wslReach: 'hidden' | 'ready' | 'stopped' | 'unavailable' } => ({
    wslGateOpen: false,
    wslReach: 'hidden'
  })
)

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => hoisted.wslGateOpen
}))

vi.mock('../../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostPhoneGate: () => ({
    reach: async () => hoisted.wslReach,
    reachAll: async () => new Map()
  })
}))

function createPairingCode(seed: string): string {
  return encodePairingOffer({
    v: 2,
    endpoint: `wss://${seed}.example/runtime`,
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken: `token-${seed}`
  })
}

describe('findRelayableEnvironment exact-ID security boundary', () => {
  const tempDirs: string[] = []
  let userDataPath: string

  beforeEach(() => {
    useInlineEnvironmentStoreForCli()
    clearEnvironmentListCache()
    clearPairedTeammateViews()
    setSharedHosts(null)
    hoisted.wslGateOpen = false
    hoisted.wslReach = 'hidden'
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-find-relayable-'))
    tempDirs.push(userDataPath)
  })

  afterEach(async () => {
    clearEnvironmentListCache()
    clearPairedTeammateViews()
    setSharedHosts(null)
    await removeTempDirs(tempDirs.splice(0))
  })

  afterAll(async () => {
    await closeEnvironmentStore()
  })

  it('resolves exact saved IDs and rejects names, unknown IDs, shared hosts, teammate views, and hidden WSL hosts', async () => {
    const saved = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'ExactName',
      pairingCode: createPairingCode('saved-1')
    })

    // Exact saved ID resolves.
    const found = await findRelayableEnvironment(userDataPath, saved.id)
    expect(found?.environment.id).toBe(saved.id)
    expect(found?.reach).toBeNull()

    // Name fallback and unknown IDs must never match even though resolveEnvironment matches by name.
    expect((await resolveEnvironment(userDataPath, saved.name)).id).toBe(saved.id)
    expect(await findRelayableEnvironment(userDataPath, saved.name)).toBeUndefined()
    expect(await findRelayableEnvironment(userDataPath, 'unknown-env-id')).toBeUndefined()

    // Shared-host and teammate-view synthetic IDs must never be treated as relayable saved servers.
    const sharedId = 'shared-host-1'
    setSharedHosts({
      host: (id) =>
        id === sharedId
          ? {
              name: 'Teammate Box',
              offer: {
                relay: {
                  v: 1,
                  directorUrl: 'https://director.example',
                  cellUrl: 'wss://relay.example',
                  assignmentEpoch: 1,
                  relayHostId: 'srv-1',
                  inviteToken: 'invite-1',
                  e2eeFraming: 2,
                  inviteExpiresAt: 1_000_000
                },
                hostPublicKeyB64: Buffer.alloc(32, 's').toString('base64'),
                deviceId: 'dev-1'
              },
              credential: {
                kind: 'device-key',
                deviceId: sharedId,
                sign: async () => new Uint8Array()
              },
              relay: {
                entry: () => undefined,
                save: () => {}
              }
            }
          : null,
      environmentIds: () => [sharedId],
      keptEnvironmentIds: () => [sharedId],
      ready: () => Promise.resolve()
    })
    expect((await resolveEnvironment(userDataPath, sharedId)).id).toBe(sharedId)
    expect(await findRelayableEnvironment(userDataPath, sharedId)).toBeUndefined()

    const viewKey = personWorkspaceKey({
      folderWorkspaceId: 'folder-1',
      botId: 'bot-1',
      accountId: 'acct-1'
    })
    const viewOwnerId = teammateViewOwner(viewKey)
    bindPairedTeammateView(viewKey, saved.id)
    expect((await resolveEnvironment(userDataPath, viewOwnerId)).id).toBe(viewOwnerId)
    expect(await findRelayableEnvironment(userDataPath, viewOwnerId)).toBeUndefined()

    // A relayed WSL id resolves through the paired machine, but is never a saved relayable server.
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: saved.id,
      hostEnvironmentId: 'wsl:ubuntu'
    })
    expect((await resolveEnvironment(userDataPath, relayedId)).id).toBe(relayedId)
    expect(await findRelayableEnvironment(userDataPath, relayedId)).toBeUndefined()

    // Hidden WSL hosts are excluded; ready WSL hosts resolve with their reach.
    const wslPairing = encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:41000/runtime',
      publicKeyB64: Buffer.alloc(32, 'wsl-1').toString('base64'),
      deviceToken: 'token-wsl-1'
    })
    const wslEnv = await addWslHostEnvironment(userDataPath, {
      id: 'wsl:ubuntu',
      name: 'Ubuntu (WSL)',
      pairingCode: wslPairing,
      record: { kind: 'wsl', distro: 'Ubuntu', localPort: 41000, remotePort: 6800 }
    })
    hoisted.wslGateOpen = true
    hoisted.wslReach = 'hidden'
    expect(await findRelayableEnvironment(userDataPath, wslEnv.id)).toBeUndefined()

    hoisted.wslReach = 'ready'
    const visibleWsl = await findRelayableEnvironment(userDataPath, wslEnv.id)
    expect(visibleWsl?.environment.id).toBe(wslEnv.id)
    expect(visibleWsl?.reach).toBe('ready')
  })
})
