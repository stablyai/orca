import type { E2EEKeypair } from '../../rpc/server/pairing/e2ee-keypair'

/** What worker join needs from the process that serves this runtime (desktop or headless). */
export type WorkerJoinHost = {
  userDataPath: string
  keypair(): E2EEKeypair | null
  /** The listener's own endpoint, e.g. `ws://0.0.0.0:6768`; null until it listens. */
  boundEndpoint(): string | null
  /** Coordinator side: listens on the network, not only on loopback (a pinned --bind stays). */
  ensureNetworkExposure(): Promise<void>
  /** `--pairing-address` of `orca serve`; null when not given. */
  pairingAddress(): string | null
  /** Worker side: a runtime-scope pairing link for its coordinator; null when pairing is unavailable. */
  createCoordinatorPairingCode(): string | null
  /** Worker side, once joined: revokes every paired device but the coordinator's. */
  keepOnlyDevice(deviceId: string): void
}

let installed: WorkerJoinHost | null = null
const listeners = new Set<(host: WorkerJoinHost) => void>()

export function installWorkerJoinHost(host: WorkerJoinHost): void {
  installed = host
  for (const listener of listeners) {
    listener(host)
  }
}

export function workerJoinHost(): WorkerJoinHost | null {
  return installed
}

/** Runs now when the host is installed, else once it is. */
export function whenWorkerJoinHost(listener: (host: WorkerJoinHost) => void): void {
  if (installed) {
    listener(installed)
    return
  }
  listeners.add(listener)
}
