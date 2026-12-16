import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { addEnvironmentFromPairingCode } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  closeRemoteRuntimeRequestConnection,
  sendRemoteRuntimeSharedControlRequest
} from '../connections/runtime-environment-request-connections'
import { listRuntimeEnvironmentTransportIds } from '../connections/runtime-environment-transport-retirement'
import {
  NO_SHARED_HOSTS,
  setSharedHosts
} from '../../../../shared/remote-runtime/pairing/shared-host-keys'

type SavedRecord = { id: string; name: string; pairingRevision?: number; createdAt?: number }

/** A saved-server registry on disk and a server that accepts then drops every dial, so a held
 *  shared-control socket keeps redialing exactly as it does against a server that is gone. */
export async function startRemovedServerFixture(userDataPath: string) {
  // This computer keeps no shares here, so the saved list alone decides which hosts are known.
  setSharedHosts(NO_SHARED_HOSTS)
  const dialServer = createServer((socket) => socket.destroy())
  await new Promise<void>((resolve) => dialServer.listen(0, '127.0.0.1', resolve))
  const address = dialServer.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const offer = {
    v: 2 as const,
    endpoint: `ws://127.0.0.1:${port}`,
    deviceToken: 'device-token',
    publicKeyB64: Buffer.alloc(32, 3).toString('base64')
  }
  const kept = await addEnvironmentFromPairingCode(userDataPath, {
    name: 'kept',
    pairingCode: encodePairingOffer(offer)
  })
  const storePath = getEnvironmentStorePath(userDataPath)
  const store: { environments: SavedRecord[] } = JSON.parse(readFileSync(storePath, 'utf8'))
  const template = store.environments[0]
  const pairing = pairedRuntimeConnectionFromOffer(offer)
  return {
    keptId: kept.id,
    /** Rewrites the registry the way `orca environment rm`/re-pairing does from another process. */
    save: (servers: { id: string; pairingRevision?: number }[]): void => {
      const environments = servers.map(({ id, pairingRevision }) => ({
        ...template,
        id,
        name: id,
        ...(pairingRevision === undefined ? {} : { pairingRevision })
      }))
      writeFileSync(storePath, JSON.stringify({ ...store, environments }))
    },
    /** A caller that resolved this server opens (and keeps redialing) its shared-control socket. */
    dial: (environmentId: string): void => {
      void sendRemoteRuntimeSharedControlRequest(
        environmentId,
        pairing,
        'status.get',
        undefined,
        200
      ).catch(() => {})
    },
    held: (): Set<string> => listRuntimeEnvironmentTransportIds(),
    close: (): void => {
      for (const environmentId of listRuntimeEnvironmentTransportIds()) {
        closeRemoteRuntimeRequestConnection(environmentId)
      }
      dialServer.close()
    }
  }
}
