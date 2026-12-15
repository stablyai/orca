import { createServer, type Server } from 'node:net'
import {
  readPairedServerSavedPortForwards,
  type PairedSavedPortForward,
  type PairedServerSavedPortForwards
} from '../../../shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import { configurePairedPortForwards, listPairedPortForwards } from './paired-port-forwards'

export const HOST_KEY = 'server-key-a'
export const FINGERPRINT = runtimeHostKeyFingerprint(HOST_KEY)

export async function freePort(): Promise<number> {
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!address || typeof address === 'string') {
    throw new Error('no port')
  }
  return address.port
}

export function configure(forwards: PairedSavedPortForward[], marker = false, failWrites = 0) {
  let writesToFail = failWrites
  const saved = new Map<string, unknown>()
  if (forwards.length > 0 || marker) {
    const record: PairedServerSavedPortForwards = { hostKeyFingerprint: FINGERPRINT, forwards }
    saved.set('env-1', marker ? { ...record, mirroredLinkForwardsDropped: true } : record)
  }
  configurePairedPortForwards({
    resolveConnection: async () => ({
      connection: {
        endpoint: 'ws://127.0.0.1:9',
        hostPublicKeyB64: HOST_KEY,
        credential: { kind: 'token', deviceToken: 'device-token' }
      }
    }),
    onChanged: () => {},
    saved: {
      all: () => Object.fromEntries(saved),
      set: (environmentId, next) => {
        if (writesToFail-- > 0) {
          throw new Error('disk full')
        }
        if (next) {
          saved.set(environmentId, next)
        } else {
          saved.delete(environmentId)
        }
      }
    }
  })
  return {
    replace: (record: PairedServerSavedPortForwards) => saved.set('env-1', record),
    forwards: () => readPairedServerSavedPortForwards(saved.get('env-1'))?.forwards ?? [],
    record: () => readPairedServerSavedPortForwards(saved.get('env-1'))
  }
}

export const cleanup = (sharesLoopback: () => Promise<boolean>) => ({
  sharesLoopback,
  hostKey: async () => FINGERPRINT
})

export function deferred() {
  let resolve: (value: boolean) => void = () => {}
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export const listening = () => listPairedPortForwards('env-1').map((entry) => entry.localPort)
